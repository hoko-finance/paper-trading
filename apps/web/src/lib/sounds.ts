import { useEffect } from 'react';
import {
  alertSoundNow,
  fillSoundNow,
  soundInSilentModeNow,
  tpslSoundNow,
} from '@/lib/trade-prefs';

export type SoundName = 'fill' | 'alert' | 'tp' | 'sl' | 'sl-locked';

const URLS: Readonly<Record<SoundName, string>> = {
  fill: '/sounds/fill.mp3',
  alert: '/sounds/alert.mp3',
  tp: '/sounds/tp.mp3',
  sl: '/sounds/sl.mp3',
  'sl-locked': '/sounds/sl-locked.mp3',
};

const LATE_PLAY_MS = 1500;

type AudioContextCtor = new () => AudioContext;

let ctx: AudioContext | null = null;
let ctxSession: SessionType | undefined;
const buffers = new Map<SoundName, AudioBuffer>();
const loading = new Map<SoundName, Promise<AudioBuffer | null>>();

type SessionType = 'playback' | 'ambient';

interface AudioSessionLike {
  type: string;
}

function audioSession(): AudioSessionLike | undefined {
  const n = (globalThis as { navigator?: { audioSession?: AudioSessionLike } })
    .navigator;
  return n?.audioSession;
}

export function silentModeSettable(): boolean {
  if (!audioSession()) return false;
  const n = (globalThis as { navigator?: { maxTouchPoints?: number } })
    .navigator;
  return (n?.maxTouchPoints ?? 0) > 0;
}

function wantedSession(): SessionType {
  return soundInSilentModeNow() ? 'playback' : 'ambient';
}

function sessionToSet(
  current: string,
  want: SessionType,
): SessionType | undefined {
  if (current === want) return undefined;
  if (want === 'ambient' && current === 'auto') return undefined;
  return want;
}

function applySession(inGesture: boolean): void {
  const s = audioSession();
  if (!s) return;
  const want = wantedSession();
  const next = sessionToSet(s.type, want);
  if (next) {
    try {
      s.type = next;
    } catch {}
  }
  if (inGesture && ctx && ctxSession !== want) {
    void ctx.close().catch(() => {});
    ctx = null;
  }
}

function audioContext(): AudioContext | null {
  if (ctx) return ctx;
  const g = globalThis as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  ctxSession = audioSession() ? wantedSession() : undefined;
  return ctx;
}

function resume(c: AudioContext): void {
  if (c.state !== 'running') void c.resume().catch(() => {});
}

function load(c: AudioContext, name: SoundName): Promise<AudioBuffer | null> {
  const cached = buffers.get(name);
  if (cached) return Promise.resolve(cached);
  const inFlight = loading.get(name);
  if (inFlight) return inFlight;
  const p = (async () => {
    try {
      const res = await fetch(URLS[name]);
      if (!res.ok) return null;
      const data = await res.arrayBuffer();
      const decoded = await c.decodeAudioData(data);
      buffers.set(name, decoded);
      return decoded;
    } catch {
      return null;
    } finally {
      loading.delete(name);
    }
  })();
  loading.set(name, p);
  return p;
}

function start(c: AudioContext, b: AudioBuffer): void {
  try {
    const src = c.createBufferSource();
    src.buffer = b;
    src.connect(c.destination);
    src.start();
  } catch {}
}

export function playSound(name: SoundName): void {
  applySession(false);
  const c = audioContext();
  if (!c) return;
  resume(c);
  const ready = buffers.get(name);
  if (ready) {
    start(c, ready);
    return;
  }
  const asked = Date.now();
  void load(c, name).then((b) => {
    if (b && Date.now() - asked <= LATE_PLAY_MS) start(c, b);
  });
}

export function playAlertSound(): void {
  if (alertSoundNow()) playSound('alert');
}

function enabledSounds(): SoundName[] {
  const on: SoundName[] = [];
  if (fillSoundNow()) on.push('fill');
  if (alertSoundNow()) on.push('alert');
  if (tpslSoundNow()) on.push('tp', 'sl', 'sl-locked');
  return on;
}

export function unlockSounds(): void {
  const on = enabledSounds();
  if (on.length === 0) return;
  applySession(true);
  const c = audioContext();
  if (!c) return;
  resume(c);
  for (const name of on) void load(c, name);
}

const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'keydown'];

export function useSoundUnlock(): void {
  useEffect(() => {
    const on = () => unlockSounds();
    for (const e of UNLOCK_EVENTS) {
      window.addEventListener(e, on, { capture: true, passive: true });
    }
    return () => {
      for (const e of UNLOCK_EVENTS) {
        window.removeEventListener(e, on, { capture: true });
      }
    };
  }, []);
}

export function resetSoundsForTest(): void {
  ctx = null;
  ctxSession = undefined;
  buffers.clear();
  loading.clear();
}
