import { Button } from '@hoko/ui';
import { RefreshCw, X } from 'lucide-react';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useLocation } from 'react-router-dom';
import { create } from 'zustand';
import { ActionHint } from '@/components/hint';
import { InstallGuideSheet } from '@/components/install-guide';
import { t } from '@/i18n';
import {
  type InstallHintKind,
  installHintAllowedOn,
  installHintKind,
  installHintSnoozed,
} from '@/lib/install-hint-policy';
import { isStandalone } from '@/lib/notifications';
import { BRAND } from '@/lib/product-brand';
import { useInstallPrompt, useServiceWorkerUpdate } from '@/lib/pwa';

const useUpdatePromptShown = create<boolean>(() => false);

const promptHeights = new Map<symbol, number>();

function writePromptSpace() {
  const h = Math.max(0, ...promptHeights.values());
  const root = document.documentElement.style;
  if (h > 0) {
    root.setProperty('--bottom-prompt-space', `calc(${h}px + 0.75rem)`);
  } else {
    root.removeProperty('--bottom-prompt-space');
  }
}

function BottomPromptSlot({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const key = Symbol('bottom-prompt');
    const measure = () => {
      promptHeights.set(key, el.offsetHeight);
      writePromptSpace();
    };
    measure();
    const ro =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      promptHeights.delete(key);
      writePromptSpace();
    };
  }, []);
  return (
    <div
      ref={ref}
      className='fixed inset-x-4 bottom-[calc(var(--tabbar-h)+0.75rem)] z-50 md:inset-x-auto md:right-6 md:bottom-[calc(var(--statusbar-h)+1.5rem)] md:w-84'
    >
      {children}
    </div>
  );
}

export function PwaUpdatePrompt() {
  const { needRefresh, update, dismiss } = useServiceWorkerUpdate();
  useEffect(() => {
    useUpdatePromptShown.setState(needRefresh, true);
  }, [needRefresh]);
  if (!needRefresh) return null;
  return (
    <BottomPromptSlot>
      <div className='flex items-center gap-3 rounded-lg border border-input bg-card p-3.5 shadow-lg'>
        <RefreshCw size={16} className='shrink-0 text-primary' />
        <div className='flex-1'>
          <div className='font-semibold text-[13px]'>
            {t('shell-new-version-available')}
          </div>
          <div className='mt-0.5 text-[11px] text-muted-foreground'>
            {t('shell-updating-reloads-page-finish-any-order')}
          </div>
        </div>
        <div className='flex shrink-0 flex-col gap-1'>
          <Button
            size='sm'
            className='h-7 pointer-coarse:min-h-8 px-2.5 text-[11px]'
            onClick={update}
          >
            {t('shell-update-now')}
          </Button>
          <ActionHint text={t('shell-remind-me-again-30-minutes')}>
            <button
              type='button'
              onClick={dismiss}
              className='h-7 pointer-coarse:h-8 cursor-pointer rounded-md px-2.5 text-[11px] text-muted-foreground hover:text-foreground'
            >
              {t('shell-later')}
            </button>
          </ActionHint>
        </div>
      </div>
    </BottomPromptSlot>
  );
}

const DISMISS_KEY = 'hoko-install-hint-dismissed-at';
const SHOW_DELAY_MS = 2500;

function readDismissedAt(): number | null {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    return raw == null ? null : Number(raw);
  } catch {
    return null;
  }
}

function writeDismissedAt(now: number) {
  try {
    localStorage.setItem(DISMISS_KEY, String(now));
  } catch {}
}

export function InstallHint() {
  const { canInstall, promptInstall } = useInstallPrompt();
  const updateShown = useUpdatePromptShown();
  const { pathname } = useLocation();
  const [ready, setReady] = useState(false);
  const [guideKind, setGuideKind] = useState<Exclude<
    InstallHintKind,
    'android-prompt'
  > | null>(null);
  const [dismissed, setDismissed] = useState(() =>
    installHintSnoozed(readDismissedAt(), Date.now()),
  );

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), SHOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!ready || dismissed || updateShown) return null;
  if (guideKind === null && !installHintAllowedOn(pathname)) return null;
  const kind = installHintKind({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: isStandalone(),
    canPrompt: canInstall,
  });
  if (kind == null) return null;

  const dismiss = () => {
    writeDismissedAt(Date.now());
    setDismissed(true);
  };
  const install = async () => {
    const outcome = await promptInstall();
    if (outcome !== 'unavailable') dismiss();
  };

  return (
    <BottomPromptSlot>
      <div className='relative flex gap-3 rounded-lg border border-input bg-card p-3.5 pr-9 shadow-lg'>
        <img
          src={BRAND.appIcon}
          alt=''
          className='size-10 shrink-0 rounded-[10px]'
        />
        <div className='min-w-0 flex-1'>
          <div className='font-semibold text-[13px]'>
            {t(BRAND.installTitle)}
          </div>
          <div className='mt-0.5 text-[11px] text-muted-foreground'>
            {kind === 'in-app'
              ? t('shell-app-browser-open-page-system-browser')
              : kind === 'ios'
                ? t(BRAND.installHintIos)
                : t('shell-opens-full-screen-like-app-one')}
          </div>
          <Button
            size='sm'
            className='mt-2 h-7 px-3 text-[11px]'
            onClick={
              kind === 'android-prompt'
                ? () => void install()
                : () => setGuideKind(kind)
            }
          >
            {kind === 'android-prompt'
              ? t('shell-install')
              : t('shell-show-me-how')}
          </Button>
        </div>
        <ActionHint text={t('shell-dont-remind-me-14-days')}>
          <button
            type='button'
            onClick={dismiss}
            aria-label={t('order-close')}
            className='absolute top-1.5 right-1.5 flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground'
          >
            <X size={14} />
          </button>
        </ActionHint>
      </div>
      {guideKind !== null ? (
        <InstallGuideSheet
          kind={guideKind}
          onClose={() => setGuideKind(null)}
        />
      ) : null}
    </BottomPromptSlot>
  );
}
