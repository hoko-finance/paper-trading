import { describe, expect, test } from 'bun:test';
import {
  POSITIONS_POLL_FAST_MS,
  POSITIONS_POLL_MS,
  positionsBeat,
  positionsPoll,
} from '../apps/web/src/lib/perp-positions-poll';

describe('position polling tiers', () => {
  test('fast tier 3s, slow tier 10s, and the staleTime of the fast tier is shorter than its own interval', () => {
    positionsBeat.markSent(Date.now());
    const fast = positionsPoll(true);
    const slow = positionsPoll(false);
    expect(fast.refetchInterval()).toBeGreaterThan(POSITIONS_POLL_FAST_MS - 50);
    expect(fast.refetchInterval()).toBeLessThanOrEqual(POSITIONS_POLL_FAST_MS);
    expect(slow.refetchInterval()).toBeGreaterThan(POSITIONS_POLL_MS - 50);
    expect(slow.refetchInterval()).toBeLessThanOrEqual(POSITIONS_POLL_MS);
    expect(fast.staleTime).toBeLessThan(POSITIONS_POLL_FAST_MS);
    expect(slow.staleTime).toBeLessThan(POSITIONS_POLL_MS);
  });

  test('queryFn of the position query sets anchors on dispatch and settle', async () => {
    const src = await Bun.file(
      new URL('../apps/web/src/lib/perp-orders.ts', import.meta.url),
    ).text();
    const fn = src.slice(src.indexOf('export function usePerpPositionsAll'));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    expect(body).toContain('positionsBeat.markSent()');
    expect(body).toContain('positionsBeat.markSettled()');
    expect(body).toContain('...positionsPoll(');
  });

  test('the fast tier interval is in step with the server position staleness threshold', async () => {
    const src = await Bun.file(
      new URL('../apps/api/src/lib/perp-activity.ts', import.meta.url),
    ).text();
    const stale = Number(
      /const POSITIONS_STALE_AFTER_MS = ([\d_]+);/
        .exec(src)?.[1]
        ?.replace(/_/g, ''),
    );
    expect(stale).toBeGreaterThan(0);
    expect(POSITIONS_POLL_FAST_MS).toBeGreaterThanOrEqual(stale);
    expect(POSITIONS_POLL_FAST_MS).toBeLessThanOrEqual(stale * 2);
  });

  test('the panel passes the fast tier only on the positions tab', async () => {
    const panel = await Bun.file(
      new URL(
        '../apps/web/src/components/perp-positions-panel.tsx',
        import.meta.url,
      ),
    ).text();
    expect(panel).toContain("positionsFast: tab === 'positions'");
  });
});
