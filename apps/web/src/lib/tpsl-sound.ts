import {
  ACCOUNT_EVENTS_ALIAS,
  accountEvent,
  type TpslFiredEvent,
} from '@hoko/schemas';
import { useEffect } from 'react';
import { marketWs, useMarketChannels } from '@/hooks/use-market-ws';
import { playSound, type SoundName, soundsReady } from '@/lib/sounds';
import { tpslSoundNow, useTpslSound } from '@/lib/trade-prefs';

export function tpslSoundOf(
  e: Pick<TpslFiredEvent, 'role' | 'pnl'>,
): SoundName | undefined {
  switch (e.role) {
    case 'tp':
      return 'tp';
    case 'breakeven':
      return 'sl-locked';
    case 'sl':
      return e.pnl !== null && e.pnl >= 0 ? 'sl-locked' : 'sl';
    default:
      if (e.pnl === null) return undefined;
      return e.pnl > 0 ? 'tp' : e.pnl < 0 ? 'sl' : 'sl-locked';
  }
}

const PLAYED_KEY = 'hoko:tpsl-sound:played';
const PLAYED_MAX = 50;
const HOLD_MS = 3_000;

const NOT_READY_DEFER_MS = 250;

interface Env {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | undefined;
  locks?: Pick<LockManager, 'request'> | undefined;
  ready?: (() => boolean) | undefined;
}

function browserEnv(): Env {
  const g = globalThis as {
    localStorage?: Storage;
    navigator?: { locks?: LockManager };
  };
  let storage: Storage | undefined;
  try {
    storage = g.localStorage;
  } catch {}
  return { storage, locks: g.navigator?.locks, ready: soundsReady };
}

function playedIds(env: Env): string[] {
  try {
    const raw = env.storage?.getItem(PLAYED_KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function claim(id: string, env: Env): boolean {
  const ids = playedIds(env);
  if (ids.includes(id)) return false;
  try {
    env.storage?.setItem(
      PLAYED_KEY,
      JSON.stringify([...ids, id].slice(-PLAYED_MAX)),
    );
  } catch {}
  return true;
}

export function playOnce(
  id: string,
  play: () => void,
  env: Env = browserEnv(),
): Promise<void> {
  const attempt = () => {
    if (claim(id, env)) play();
  };
  const race = (): Promise<void> => {
    if (!env.locks) {
      attempt();
      return Promise.resolve();
    }
    return env.locks
      .request(`hoko-tpsl-sound:${id}`, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        attempt();
        await new Promise((r) => setTimeout(r, HOLD_MS));
      })
      .then(
        () => {},
        () => attempt(),
      );
  };
  if (env.ready && !env.ready()) {
    return new Promise<void>((r) => setTimeout(r, NOT_READY_DEFER_MS)).then(
      race,
    );
  }
  return race();
}

export function onAccountEvent(data: unknown, env?: Env): void {
  const parsed = accountEvent.safeParse(data);
  if (!parsed.success) return;
  const e = parsed.data;
  if (e.type !== 'tpsl-fired' || !tpslSoundNow()) return;
  const sound = tpslSoundOf(e);
  if (!sound) return;
  void playOnce(e.id, () => playSound(sound), env);
}

const CHANNELS: readonly string[] = [ACCOUNT_EVENTS_ALIAS];
const NONE: readonly string[] = [];

export function useTpslSoundEvents(signedIn: boolean): void {
  const on = useTpslSound() && signedIn;
  useMarketChannels(on ? CHANNELS : NONE);
  useEffect(() => {
    if (!on) return;
    return marketWs.onPush(ACCOUNT_EVENTS_ALIAS, (data) =>
      onAccountEvent(data),
    );
  }, [on]);
}
