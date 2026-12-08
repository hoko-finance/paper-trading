import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { playFillSound } from './fill-sound';
import {
  playAlertSound,
  playSound,
  resetSoundsForTest,
  silentModeSettable,
  unlockSounds,
} from './sounds';
import {
  alertSoundOf,
  EMPTY_TRADE_PREFS,
  resolveTradePrefs,
  soundInSilentModeOf,
  updateTradePrefs,
} from './trade-prefs';

const g = globalThis as { AudioContext?: unknown; fetch: typeof fetch };
const savedCtx = g.AudioContext;
const savedFetch = g.fetch;

let created: number;
let closed: number;
let resumed: number;
let decoded: string[];
let started: string[];
let fetched: string[];
let failDecode: boolean;
let fetchStatus: number;

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  created = 0;
  closed = 0;
  resumed = 0;
  decoded = [];
  started = [];
  fetched = [];
  failDecode = false;
  fetchStatus = 200;
  resetSoundsForTest();
  updateTradePrefs(() => EMPTY_TRADE_PREFS);
  g.fetch = (async (url: string) => {
    fetched.push(url);
    return new Response(new TextEncoder().encode(url), {
      status: fetchStatus,
    });
  }) as unknown as typeof fetch;
  g.AudioContext = class {
    state = 'suspended';
    destination = {};
    constructor() {
      created++;
    }
    close() {
      closed++;
      return Promise.resolve();
    }
    resume() {
      resumed++;
      this.state = 'running';
      return Promise.resolve();
    }
    async decodeAudioData(data: ArrayBuffer) {
      if (failDecode) throw new Error('EncodingError');
      const name = new TextDecoder().decode(data);
      decoded.push(name);
      return { name };
    }
    createBufferSource() {
      const src = {
        buffer: null as { name: string } | null,
        connect: (n: unknown) => n,
        start() {
          started.push(src.buffer?.name ?? '?');
        },
      };
      return src;
    }
  };
});

afterEach(() => {
  g.AudioContext = savedCtx;
  g.fetch = savedFetch;
  resetSoundsForTest();
  updateTradePrefs(() => EMPTY_TRADE_PREFS);
});

describe('loading and playing', () => {
  test('first play fetches, decodes, then plays; later plays reuse the buffer', async () => {
    playSound('fill');
    await settle();
    expect(fetched).toEqual(['/sounds/fill.mp3']);
    expect(started).toEqual(['/sounds/fill.mp3']);
    playSound('fill');
    expect(started).toHaveLength(2);
    expect(fetched).toHaveLength(1);
    expect(decoded).toHaveLength(1);
    expect(created).toBe(1);
  });

  test('a gesture resumes the context and warms the enabled sounds', async () => {
    unlockSounds();
    await settle();
    expect(resumed).toBe(1);
    expect(fetched.sort()).toEqual([
      '/sounds/alert.mp3',
      '/sounds/fill.mp3',
      '/sounds/sl-locked.mp3',
      '/sounds/sl.mp3',
      '/sounds/tp.mp3',
    ]);
    expect(started).toEqual([]);
    playFillSound();
    expect(started).toEqual(['/sounds/fill.mp3']);
  });

  test('a load slower than the late-play window stays silent', async () => {
    let now = 1_000;
    const clock = spyOn(Date, 'now').mockImplementation(() => now);
    try {
      playSound('alert');
      now += 5_000;
      await settle();
      expect(started).toEqual([]);
      playSound('alert');
      expect(started).toEqual(['/sounds/alert.mp3']);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('failures are silent', () => {
  test('a decode failure plays nothing, and the next play tries again', async () => {
    failDecode = true;
    expect(() => playSound('fill')).not.toThrow();
    await settle();
    expect(started).toEqual([]);
    failDecode = false;
    playSound('fill');
    await settle();
    expect(fetched).toHaveLength(2);
    expect(started).toEqual(['/sounds/fill.mp3']);
  });

  test('a missing file (404) or a network error plays nothing', async () => {
    fetchStatus = 404;
    playSound('alert');
    await settle();
    g.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    playSound('alert');
    await settle();
    expect(started).toEqual([]);
    expect(decoded).toEqual([]);
  });

  test('no Web Audio at all: nothing, no fetch', async () => {
    g.AudioContext = undefined;
    expect(() => playAlertSound()).not.toThrow();
    unlockSounds();
    await settle();
    expect(fetched).toEqual([]);
  });
});

describe('the sound toggles are independent', () => {
  test('alert sound is on when never set; an unreadable value falls back', () => {
    expect(alertSoundOf(EMPTY_TRADE_PREFS)).toBe(true);
    expect(alertSoundOf({ alertSound: false })).toBe(false);
    expect(resolveTradePrefs({ alertSound: 'no' })).toEqual(EMPTY_TRADE_PREFS);
  });

  test('fill off: fill silent, alert still plays', async () => {
    updateTradePrefs((d) => ({ ...d, fillSound: false }));
    playFillSound();
    playAlertSound();
    await settle();
    expect(started).toEqual(['/sounds/alert.mp3']);
  });

  test('alert off: alert silent, fill still plays; unlock warms only fill', async () => {
    updateTradePrefs((d) => ({ ...d, alertSound: false, tpslSound: false }));
    unlockSounds();
    await settle();
    expect(fetched).toEqual(['/sounds/fill.mp3']);
    playAlertSound();
    playFillSound();
    await settle();
    expect(started).toEqual(['/sounds/fill.mp3']);
  });

  test('TP / SL on alone: unlock warms just its three (#2061)', async () => {
    updateTradePrefs((d) => ({ ...d, fillSound: false, alertSound: false }));
    unlockSounds();
    await settle();
    expect(fetched.sort()).toEqual([
      '/sounds/sl-locked.mp3',
      '/sounds/sl.mp3',
      '/sounds/tp.mp3',
    ]);
  });

  test('all off: gestures do not even create a context', async () => {
    updateTradePrefs((d) => ({
      ...d,
      fillSound: false,
      alertSound: false,
      tpslSound: false,
    }));
    unlockSounds();
    playFillSound();
    playAlertSound();
    await settle();
    expect(created).toBe(0);
    expect(fetched).toEqual([]);
  });
});

describe('silent mode (iPhone / iPad)', () => {
  const nav = globalThis.navigator as unknown as Record<string, unknown>;
  const saved = {
    audioSession: Object.getOwnPropertyDescriptor(nav, 'audioSession'),
    maxTouchPoints: Object.getOwnPropertyDescriptor(nav, 'maxTouchPoints'),
  };
  let session: { type: string };

  function device(touchPoints: number, api = true) {
    session = { type: 'auto' };
    Object.defineProperty(nav, 'audioSession', {
      configurable: true,
      value: api ? session : undefined,
    });
    Object.defineProperty(nav, 'maxTouchPoints', {
      configurable: true,
      value: touchPoints,
    });
  }

  afterEach(() => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(nav, k, d);
      else delete nav[k];
    }
  });

  test('off unless set: follows the device', () => {
    expect(soundInSilentModeOf(resolveTradePrefs({}))).toBe(false);
    expect(
      soundInSilentModeOf(resolveTradePrefs({ soundInSilentMode: true })),
    ).toBe(true);
  });

  test('the row is offered only where silent mode exists', () => {
    device(5);
    expect(silentModeSettable()).toBe(true);
    device(0);
    expect(silentModeSettable()).toBe(false);
    device(5, false);
    expect(silentModeSettable()).toBe(false);
  });

  test('on: the session plays as media, in a context made after the switch', async () => {
    device(5);
    unlockSounds();
    expect(session.type).toBe('auto');
    expect(created).toBe(1);
    updateTradePrefs((d) => ({ ...d, soundInSilentMode: true }));
    unlockSounds();
    expect(session.type).toBe('playback');
    expect(closed).toBe(1);
    expect(created).toBe(2);
    await settle();
    playAlertSound();
    expect(started).toEqual(['/sounds/alert.mp3']);
    unlockSounds();
    expect(created).toBe(2);
    updateTradePrefs((d) => ({ ...d, soundInSilentMode: false }));
    unlockSounds();
    expect(session.type).toBe('ambient');
    expect(created).toBe(3);
    unlockSounds();
    playAlertSound();
    expect(session.type).toBe('ambient');
    expect(created).toBe(3);
  });

  test('never turned on: the session is left at the browser default', () => {
    device(5);
    unlockSounds();
    playAlertSound();
    unlockSounds();
    expect(session.type).toBe('auto');
    expect(created).toBe(1);
    expect(closed).toBe(0);
  });

  test('changed outside a gesture (the setting arrives from the server): the type follows, the context stays', () => {
    device(5);
    unlockSounds();
    updateTradePrefs((d) => ({ ...d, soundInSilentMode: true }));
    playAlertSound();
    expect(session.type).toBe('playback');
    expect(closed).toBe(0);
    expect(created).toBe(1);
  });

  test('without the API nothing is touched', () => {
    device(5, false);
    updateTradePrefs((d) => ({ ...d, soundInSilentMode: true }));
    unlockSounds();
    unlockSounds();
    expect(created).toBe(1);
    expect(closed).toBe(0);
  });
});
