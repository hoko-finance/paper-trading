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

const STUCK_MS = 1000;

const STALL_WINDOW_MS = 2000;

let resumeAskedAt: number | undefined;
let clockMark: { audio: number; wall: number } | undefined;

type BrokenReason = 'closed' | 'stuck' | 'stalled';

function brokenReason(c: AudioContext, now: number): BrokenReason | undefined {
  const state = c.state as string;
  if (state === 'closed') return 'closed';
  if (state !== 'running') {
    return resumeAskedAt !== undefined && now - resumeAskedAt > STUCK_MS
      ? 'stuck'
      : undefined;
  }
  const audio = c.currentTime;
  if (clockMark && typeof audio === 'number') {
    const wall = now - clockMark.wall;
    if (wall >= STALL_WINDOW_MS && (audio - clockMark.audio) * 1000 < wall / 4)
      return 'stalled';
  }
  return undefined;
}

function markGesture(c: AudioContext, now: number): void {
  if ((c.state as string) === 'running') {
    resumeAskedAt = undefined;
    const audio = c.currentTime;
    clockMark = typeof audio === 'number' ? { audio, wall: now } : undefined;
    return;
  }
  clockMark = undefined;
  resumeAskedAt ??= now;
}

function dropContext(): void {
  const old = ctx;
  ctx = null;
  resumeAskedAt = undefined;
  clockMark = undefined;
  if (old) void old.close().catch(() => {});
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
  } catch (e) {
    noteFailure('context', undefined, e);
    return null;
  }
  ctxSession = audioSession() ? wantedSession() : undefined;
  return ctx;
}

function resume(c: AudioContext): void {
  if (c.state !== 'running')
    void c.resume().catch((e) => noteFailure('resume', undefined, e));
}

function decode(c: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    const p = c.decodeAudioData(data, resolve, reject) as
      | Promise<AudioBuffer>
      | undefined;
    if (p && typeof p.then === 'function') p.then(resolve, reject);
  });
}

function notAudio(res: Response): boolean {
  const type = res.headers.get('content-type');
  if (!type) return false;
  return !/^(audio\/|application\/octet-stream)/i.test(type);
}

async function fetchDecoded(
  c: AudioContext,
  url: string,
  init?: RequestInit,
): Promise<AudioBuffer> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new SoundLoadError('fetch', e);
  }
  if (!res.ok) throw new SoundLoadError('fetch', `HTTP ${res.status}`);
  if (notAudio(res))
    throw new SoundLoadError('not_audio', res.headers.get('content-type'));
  const data = await res.arrayBuffer();
  try {
    return await decode(c, data);
  } catch (e) {
    throw new SoundLoadError('decode', e);
  }
}

class SoundLoadError extends Error {
  constructor(
    readonly stage: FailureStage,
    readonly detail: unknown,
  ) {
    super(stage);
  }
}

function load(c: AudioContext, name: SoundName): Promise<AudioBuffer | null> {
  const cached = buffers.get(name);
  if (cached) return Promise.resolve(cached);
  const inFlight = loading.get(name);
  if (inFlight) return inFlight;
  const p = (async () => {
    try {
      let decoded: AudioBuffer;
      try {
        decoded = await fetchDecoded(c, URLS[name]);
      } catch (e) {
        if (!(e instanceof SoundLoadError) || e.stage === 'fetch') throw e;
        noteFailure(e.stage, name, e.detail);
        decoded = await fetchDecoded(c, `${URLS[name]}?fresh=${Date.now()}`, {
          cache: 'no-store',
        });
      }
      buffers.set(name, decoded);
      return decoded;
    } catch (e) {
      if (e instanceof SoundLoadError) noteFailure(e.stage, name, e.detail);
      else noteFailure('fetch', name, e);
      return null;
    } finally {
      loading.delete(name);
    }
  })();
  loading.set(name, p);
  return p;
}

function start(c: AudioContext, b: AudioBuffer, name: SoundName): void {
  try {
    const src = c.createBufferSource();
    src.buffer = b;
    src.connect(c.destination);
    src.start();
  } catch (e) {
    noteFailure('start', name, e);
  }
}

export function playSound(name: SoundName): void {
  applySession(false);
  if (ctx && (ctx.state as string) === 'closed') dropContext();
  const c = audioContext();
  if (!c) return;
  resume(c);
  const ready = buffers.get(name);
  if (ready) {
    start(c, ready, name);
    return;
  }
  const asked = Date.now();
  void load(c, name).then((b) => {
    if (b && Date.now() - asked <= LATE_PLAY_MS) start(c, b, name);
  });
}

export function playAlertSound(): void {
  if (alertSoundNow()) playSound('alert');
}

export function soundsReady(): boolean {
  return ctx !== null && ctx.state === 'running';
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
  const now = Date.now();
  if (ctx) {
    const reason = brokenReason(ctx, now);
    if (reason) {
      noteFailure(
        reason === 'closed' ? 'context' : reason,
        undefined,
        ctx.state,
      );
      dropContext();
    }
  }
  const c = audioContext();
  if (!c) return;
  resume(c);
  markGesture(c, now);
  for (const name of on) void load(c, name);
}

const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'keydown'];

export function useSoundUnlock(): void {
  useEffect(() => {
    const on = () => unlockSounds();
    for (const e of UNLOCK_EVENTS) {
      window.addEventListener(e, on, { capture: true, passive: true });
    }
    const w = window as { hokoSounds?: () => SoundStatus };
    w.hokoSounds = soundStatus;
    return () => {
      for (const e of UNLOCK_EVENTS) {
        window.removeEventListener(e, on, { capture: true });
      }
      if (w.hokoSounds === soundStatus) w.hokoSounds = undefined;
    };
  }, []);
}

type FailureStage =
  | 'context'
  | 'resume'
  | 'stuck'
  | 'stalled'
  | 'fetch'
  | 'not_audio'
  | 'decode'
  | 'start';

interface SoundFailure {
  stage: FailureStage;
  sound: SoundName | undefined;
  detail: string;
  at: number;
}

const FAILURES_KEPT = 20;
const failures: SoundFailure[] = [];

function detailOf(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`.slice(0, 160);
  return String(e).slice(0, 160);
}

function noteFailure(
  stage: FailureStage,
  sound: SoundName | undefined,
  e: unknown,
): void {
  const detail = detailOf(e);
  failures.push({ stage, sound, detail, at: Date.now() });
  if (failures.length > FAILURES_KEPT) failures.shift();
  try {
    reporter?.({
      stage,
      sound: sound ?? null,
      reason: e instanceof Error ? e.name : stage,
    });
  } catch {}
}

export interface SoundFailureReport {
  stage: FailureStage;
  sound: SoundName | null;
  reason: string;
}

let reporter: ((r: SoundFailureReport) => void) | undefined;

export function setSoundFailureReporter(
  next: ((r: SoundFailureReport) => void) | undefined,
): void {
  reporter = next;
}

interface SoundStatus {
  state: string | null;
  currentTime: number | null;
  sampleRate: number | null;
  session: string | null;
  loaded: SoundName[];
  enabled: SoundName[];
  failures: SoundFailure[];
}

export function soundStatus(): SoundStatus {
  return {
    state: ctx?.state ?? null,
    currentTime: typeof ctx?.currentTime === 'number' ? ctx.currentTime : null,
    sampleRate: typeof ctx?.sampleRate === 'number' ? ctx.sampleRate : null,
    session: audioSession()?.type ?? null,
    loaded: [...buffers.keys()],
    enabled: enabledSounds(),
    failures: [...failures],
  };
}

export function resetSoundsForTest(): void {
  ctx = null;
  ctxSession = undefined;
  resumeAskedAt = undefined;
  clockMark = undefined;
  buffers.clear();
  loading.clear();
  failures.length = 0;
}
