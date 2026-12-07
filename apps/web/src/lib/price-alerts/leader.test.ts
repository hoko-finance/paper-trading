import { describe, expect, test } from 'bun:test';
import { acquireLeadership } from './leader';
import { fakeLocks } from './test-fixtures';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('acquireLeadership', () => {
  test('one holder at a time; closing it hands the role to the next tab', async () => {
    const locks = fakeLocks();
    const a: boolean[] = [];
    const b: boolean[] = [];
    const releaseA = acquireLeadership('n', (l) => a.push(l), locks);
    const releaseB = acquireLeadership('n', (l) => b.push(l), locks);
    await tick();
    expect(a).toEqual([true]);
    expect(b).toEqual([]);

    releaseA();
    await tick();
    expect(a).toEqual([true, false]);
    expect(b).toEqual([true]);
    releaseB();
  });

  test('withdrawing from the queue never reports leadership', async () => {
    const locks = fakeLocks();
    const b: boolean[] = [];
    const releaseA = acquireLeadership('n', () => {}, locks);
    const releaseB = acquireLeadership('n', (l) => b.push(l), locks);
    releaseB();
    releaseA();
    await tick();
    expect(b).toEqual([]);
  });

  test('without Web Locks every tab leads (documented fallback)', () => {
    const a: boolean[] = [];
    const b: boolean[] = [];
    const releaseA = acquireLeadership('n', (l) => a.push(l), null);
    acquireLeadership('n', (l) => b.push(l), null);
    expect(a).toEqual([true]);
    expect(b).toEqual([true]);
    releaseA();
    expect(a).toEqual([true, false]);
  });
});
