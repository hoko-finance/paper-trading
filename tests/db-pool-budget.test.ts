import { describe, expect, it } from 'bun:test';
import {
  API_POOL_MAX,
  API_POSITIONS_LANE_MAX,
  API_READ_SYNC_MAX,
  ENGINE_POOL_MAX,
  POOL_HEADROOM,
  POOL_IDLE_TIMEOUT_SEC,
  POOL_MAX_DEFAULT,
  SESSION_POOL_SIZE,
} from '../packages/db/src/client';

describe('database connection budget', () => {
  it('quotas of the two resident processes + headroom fit in the session pool', () => {
    expect(API_POOL_MAX + ENGINE_POOL_MAX + POOL_HEADROOM).toBeLessThanOrEqual(
      SESSION_POOL_SIZE,
    );
  });

  it('the two read-trigger gates combined stay within 3/4 of the pool (scheduled fallback is excluded, see #836)', () => {
    expect(API_READ_SYNC_MAX).toBeGreaterThan(0);
    expect(API_POSITIONS_LANE_MAX).toBeGreaterThan(0);
    expect(API_READ_SYNC_MAX).toBeLessThanOrEqual(API_POOL_MAX / 2);
    expect(API_READ_SYNC_MAX + API_POSITIONS_LANE_MAX).toBeLessThanOrEqual(
      (API_POOL_MAX * 3) / 4,
    );
  });

  it('callers without a registered quota get a small one, clearly below the postgres.js default of 10', () => {
    expect(POOL_MAX_DEFAULT).toBeLessThan(10);
    expect(POOL_MAX_DEFAULT).toBeLessThan(ENGINE_POOL_MAX);
  });

  it('the idle release timeout is finite and shorter than one max_lifetime round (about 1 hour)', () => {
    expect(POOL_IDLE_TIMEOUT_SEC).toBeGreaterThan(0);
    expect(POOL_IDLE_TIMEOUT_SEC).toBeLessThan(3_600);
  });
});
