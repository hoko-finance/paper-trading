import { expect, test } from 'bun:test';
import {
  errDetail,
  TIMED_OUT,
  withTimeout,
} from '../apps/web/src/lib/deadline';

function hangForever<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

test('a hung task returns the sentinel at the deadline instead of staying hung', async () => {
  const started = Date.now();
  const result = await withTimeout(hangForever<string>(), 20);
  expect(result).toBe(TIMED_OUT);
  expect(Date.now() - started).toBeLessThan(1000);
});

test('timeout is a return value, not an exception: callers must be able to handle it apart from "really threw"', async () => {
  expect(await withTimeout(hangForever<number>(), 10)).toBe(TIMED_OUT);
});

test('when the task finishes first it is returned as is; return values like null are not taken as a timeout', async () => {
  expect(await withTimeout(Promise.resolve('ok'), 50)).toBe('ok');
  expect(await withTimeout(Promise.resolve(null), 50)).toBe(null);
});

test('errors thrown by the task itself are rethrown as is, not swallowed as a timeout', async () => {
  const boom = Promise.reject(new TypeError('no active registration'));
  expect(withTimeout(boom, 50)).rejects.toThrow('no active registration');
});

test('the raw exception text carries name and is truncated to fit in a toast', () => {
  expect(errDetail(new TypeError('no active registration'))).toBe(
    'TypeError: no active registration',
  );
  expect(errDetail('plain string')).toBe('plain string');
  const long = errDetail(new Error('x'.repeat(300)));
  expect(long.length).toBe(121);
  expect(long.endsWith('…')).toBe(true);
});
