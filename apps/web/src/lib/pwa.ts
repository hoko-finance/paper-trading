import { useRegisterSW } from 'virtual:pwa-register/react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { currentLang } from '@/i18n';
import {
  SNOOZE_MS,
  settleSnooze,
  shouldPromptUpdate,
} from './pwa-update-policy';
import { publishUpdateState } from './pwa-update-state';

const UPDATE_CHECK_MS = 60 * 60 * 1000;

const LANG_CACHE = 'hoko-meta';
const LANG_CACHE_KEY = '/__hoko_lang';

async function mirrorLangToServiceWorker(): Promise<void> {
  try {
    const cache = await caches.open(LANG_CACHE);
    await cache.put(LANG_CACHE_KEY, new Response(currentLang()));
  } catch {}
}

export interface ServiceWorkerUpdate {
  needRefresh: boolean;
  offlineReady: boolean;
  update: () => void;
  dismiss: () => void;
}

export function useServiceWorkerUpdate(): ServiceWorkerUpdate {
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const [snoozedUntil, setSnoozedUntil] = useState(0);
  const [alreadyApplied, setAlreadyApplied] = useState(false);
  const [claimedByNewSw, setClaimedByNewSw] = useState(false);

  const {
    needRefresh: [needRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      void mirrorLangToServiceWorker();
      if (!registration) return;
      registrationRef.current = registration;
      const check = () => {
        if (document.visibilityState !== 'visible') return;
        void registration.update();
      };
      setInterval(check, UPDATE_CHECK_MS);
      document.addEventListener('visibilitychange', check);

      const uncontrolled =
        registration.active != null &&
        navigator.serviceWorker.controller == null;
      if (uncontrolled) {
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => setClaimedByNewSw(true),
          { once: true },
        );
      }
    },
    onNeedRefresh() {
      setAlreadyApplied(false);
    },
  });

  useEffect(() => {
    if (snoozedUntil === 0) return;
    const settle = () => {
      const outcome = settleSnooze({
        now: Date.now(),
        snoozedUntil,
        hasWaitingWorker: registrationRef.current?.waiting != null,
        claimedByNewSw,
      });
      if (outcome === 'pending') return;
      if (outcome === 'drop') setAlreadyApplied(true);
      setSnoozedUntil(0);
    };
    const timer = setTimeout(settle, Math.max(snoozedUntil - Date.now(), 0));
    document.addEventListener('visibilitychange', settle);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', settle);
    };
  }, [snoozedUntil, claimedByNewSw]);

  const update = useCallback(() => {
    if (claimedByNewSw) {
      window.location.reload();
      return;
    }
    void updateServiceWorker(true);
  }, [claimedByNewSw, updateServiceWorker]);

  const dismiss = useCallback(() => {
    setOfflineReady(false);
    setSnoozedUntil(Date.now() + SNOOZE_MS);
  }, [setOfflineReady]);

  const prompt = shouldPromptUpdate({
    needRefresh,
    claimedByNewSw,
    alreadyApplied,
    snoozedUntil,
  });
  useEffect(() => {
    publishUpdateState({ needRefresh: prompt, update });
  }, [prompt, update]);

  return { needRefresh: prompt, offlineReady, update, dismiss };
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();

function setDeferredPrompt(e: BeforeInstallPromptEvent | null) {
  deferredPrompt = e;
  for (const fn of promptListeners) fn();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    setDeferredPrompt(e as BeforeInstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => setDeferredPrompt(null));
}

function subscribePrompt(fn: () => void) {
  promptListeners.add(fn);
  return () => {
    promptListeners.delete(fn);
  };
}

export function useInstallPrompt(): {
  canInstall: boolean;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
} {
  const deferred = useSyncExternalStore(
    subscribePrompt,
    () => deferredPrompt,
    () => null,
  );

  const promptInstall = useCallback(async () => {
    const e = deferredPrompt;
    if (!e) return 'unavailable' as const;
    setDeferredPrompt(null);
    await e.prompt();
    const { outcome } = await e.userChoice;
    return outcome;
  }, []);

  return { canInstall: deferred !== null, promptInstall };
}
