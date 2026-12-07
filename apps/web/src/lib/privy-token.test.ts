import { describe, expect, test } from 'bun:test';

async function freshHolder() {
  return import(`./privy-token?case=${Math.random()}`) as Promise<
    typeof import('./privy-token')
  >;
}

describe('privy-token', () => {
  test('calls before the bridge hands over wait, and are forwarded to Privy afterwards', async () => {
    const holder = await freshHolder();
    let settled = false;
    const pending = holder.getAccessToken().then((t) => {
      settled = true;
      return t;
    });
    await Bun.sleep(5);
    expect(settled).toBe(false);
    holder.providePrivyTokenSource(async () => 'tok');
    expect(await pending).toBe('tok');
    expect(await holder.getAccessToken()).toBe('tok');
  });

  test('only the first handover counts (StrictMode double mount does not switch source)', async () => {
    const holder = await freshHolder();
    holder.providePrivyTokenSource(async () => 'first');
    holder.providePrivyTokenSource(async () => 'second');
    expect(await holder.getAccessToken()).toBe('first');
  });

  test('bridge fails to load: waiting and later callers all get null', async () => {
    const holder = await freshHolder();
    const pending = holder.getAccessToken();
    holder.providePrivyTokenSource(null);
    expect(await pending).toBeNull();
    expect(await holder.getAccessToken()).toBeNull();
  });
});
