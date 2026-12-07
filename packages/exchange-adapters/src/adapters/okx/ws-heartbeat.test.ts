import { beforeAll, describe, expect, test } from 'bun:test';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import { ReconnectingWs } from '../../core/ws';
import {
  IDLE_MODE_WORST_CASE_FACTOR,
  OKX_WS_HEARTBEAT,
  OKX_WS_IDLE_CUTOFF_MS,
} from './ws-heartbeat';

describe('heartbeat config (numeric checks)', () => {
  test('worst-case ping interval leaves headroom under the OKX 30s limit', () => {
    const worst = OKX_WS_HEARTBEAT.pingIdleMs * IDLE_MODE_WORST_CASE_FACTOR;
    expect(worst).toBeLessThan(OKX_WS_IDLE_CUTOFF_MS);
    expect(OKX_WS_HEARTBEAT.pingIdleMs).toBeLessThanOrEqual(
      OKX_WS_IDLE_CUTOFF_MS / 2,
    );
  });

  test('semantics are interval, not idle', () => {
    expect(OKX_WS_HEARTBEAT.pingMode).toBe('interval');
  });

  test('dead threshold is no earlier than the limit OKX itself enforces (avoids judging healthy connections dead)', () => {
    expect(
      OKX_WS_HEARTBEAT.pingIdleMs + OKX_WS_HEARTBEAT.pongTimeoutMs,
    ).toBeGreaterThanOrEqual(OKX_WS_IDLE_CUTOFF_MS);
  });
});

function pongOnlyServer(pongDelayMs: number) {
  const pingAt: number[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) =>
      srv.upgrade(req) ? undefined : new Response('nope', { status: 400 }),
    websocket: {
      message(ws, raw) {
        if (String(raw) !== 'ping') return;
        pingAt.push(Date.now());
        setTimeout(() => {
          try {
            ws.send('pong');
          } catch {}
        }, pongDelayMs);
      },
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}`,
    pingAt,
    stop: () => server.stop(true),
  };
}

function maxGap(at: number[]): number {
  if (at.length < 2) return Number.POSITIVE_INFINITY;
  let max = 0;
  for (let i = 1; i < at.length; i++) {
    max = Math.max(max, (at[i] as number) - (at[i - 1] as number));
  }
  return max;
}

const IDLE_MS = 2_000;
const RUN_MS = 6_500;

const PONG_DELAY_MS = 50;

async function collectPings(
  pingMode: 'idle' | 'interval',
): Promise<{ gap: number; count: number }> {
  const ex = pongOnlyServer(PONG_DELAY_MS);
  const ws = new ReconnectingWs({
    url: ex.url,
    label: `hb-${pingMode}`,
    onOpen: () => {},
    onMessage: () => {},
    pingIdleMs: IDLE_MS,
    pingMode,
    pongTimeoutMs: IDLE_MS,
    buildPing: () => 'ping',
  });
  await new Promise((r) => setTimeout(r, RUN_MS));
  ws.close();
  ex.stop();
  return { gap: maxGap(ex.pingAt), count: ex.pingAt.length };
}

describe('heartbeat behavior (real connection, inbound only pong)', () => {
  let interval: { gap: number; count: number };
  let idle: { gap: number; count: number };
  beforeAll(async () => {
    [interval, idle] = await Promise.all([
      collectPings('interval'),
      collectPings('idle'),
    ]);
  }, RUN_MS * 3);

  test('interval: ping spacing stays pinned to pingIdleMs, not delayed by pong', () => {
    expect(interval.count).toBeGreaterThanOrEqual(3);
    expect(interval.gap).toBeLessThan(IDLE_MS * 1.3);
  });

  test('idle (control): pong resets the clock, ping spacing drifts above 1.3×', () => {
    expect(idle.gap).toBeGreaterThan(IDLE_MS * 1.3);
  });
});

describe('wiring', () => {
  const files: string[] = [
    './ws-public.ts',
    ...(PAPER_ONLY_BUILD ? [] : ['./ws-private.ts']),
  ];

  test.each(files)(
    '%s uses the shared constants, no hand-written heartbeat numbers',
    async (rel: string) => {
      const src = await Bun.file(new URL(rel, import.meta.url)).text();
      expect(src).toContain('...OKX_WS_HEARTBEAT');
      for (const key of [
        'pingIdleMs',
        'pingMode',
        'pongTimeoutMs',
        'buildPing',
      ]) {
        expect(src).not.toMatch(new RegExp(`\\b${key}\\s*:`));
      }
    },
  );
});
