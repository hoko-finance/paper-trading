import { describe, expect, test } from 'bun:test';

const read = (p: string) =>
  Bun.file(new URL(`../${p}`, import.meta.url)).text();

describe('position private push wiring', () => {
  test('panel: subscribing to push uses the same condition as the fast tier', async () => {
    const panel = await read(
      'apps/web/src/components/perp-positions-panel.tsx',
    );
    expect(panel).toContain("positionsFast: tab === 'positions'");
    expect(panel).toContain("useAccountPositionsStream(tab === 'positions')");
  });

  test('hook: alias channel + only invalidates queries', async () => {
    const hook = await read('apps/web/src/hooks/use-account-stream.ts');
    expect(hook).toContain("'acct:me:positions:'");
    expect(hook).not.toContain("'acct:me:positions'");
    expect(hook).toContain('useTradeAccountId(usePerpExchange())');
    expect(hook).toContain("queryKey: ['perp-positions']");
  });

  test('WS client: acct frames are dispatched and returned before entering the merge buffer', async () => {
    const ws = await read('apps/web/src/hooks/use-market-ws.ts');
    const dispatch = ws.slice(ws.indexOf('private dispatch('));
    const acct = dispatch.indexOf("channel.startsWith('acct:')");
    const buffer = dispatch.indexOf('pendingTickers.set');
    expect(acct).toBeGreaterThan(-1);
    expect(buffer).toBeGreaterThan(-1);
    expect(acct).toBeLessThan(buffer);
    expect(dispatch.slice(acct, buffer)).toMatch(/return;/);
  });

  test('hub: translates the me alias on subscribe and back on fanout; acct:* subscriptions register demand keys', async () => {
    const hub = await read('apps/api/src/ws/hub.ts');
    expect(hub).toContain('resolveAlias(msg.channel, conn.userId)');
    expect(hub).toContain("kind: 'psubscribe'");
    expect(hub).toContain("channels: ['md:*', 'acct:*']");
    expect(hub).toContain("'acct:demand:positions:'");
    expect(hub).toMatch(/channel\.startsWith\('acct:'\) \? aliasOf\(channel\)/);
  });

  test('engine and api use the same internal channel name', async () => {
    const engine = await read('apps/engine/src/account-stream/manager.ts');
    const api = await read('apps/api/src/lib/perp-positions-stream.ts');
    const name = /POSITIONS_CHANGED_CHANNEL = '([^']+)'/;
    expect(name.exec(engine)?.[1]).toBeDefined();
    expect(name.exec(api)?.[1]).toBe(name.exec(engine)?.[1]);
    const hub = await read('apps/api/src/ws/hub.ts');
    const prefix = /DEMAND_KEY_PREFIX = '([^']+)'/.exec(engine)?.[1];
    expect(prefix).toBeDefined();
    expect(hub).toContain(`'${prefix}'`);
    const acctPrefix = /ACCOUNT_DEMAND_KEY_PREFIX = '([^']+)'/.exec(
      engine,
    )?.[1];
    expect(acctPrefix).toBe('acct:demand:positions-acct:');
    expect(hub).toContain(`'${acctPrefix}'`);
  });
});
