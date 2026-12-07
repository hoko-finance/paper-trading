import { describe, expect, test } from 'bun:test';
import journal from '../packages/db/drizzle/meta/_journal.json';
import { CLOUD_REBIND_EXEMPT } from './helpers/cloud-fixtures';

interface Snapshot {
  tables: Record<string, { columns: Record<string, unknown> }>;
}

const last = journal.entries[journal.entries.length - 1];
const snapshot: Snapshot = await import(
  `../packages/db/drizzle/meta/${String(last?.idx).padStart(4, '0')}_snapshot.json`
).then((m) => m.default ?? m);

const source = await Bun.file(
  new URL('../apps/api/src/routes/exchange-accounts.ts', import.meta.url)
    .pathname,
).text();

const clearBody = (() => {
  const start = source.indexOf('async function clearExchangeOrderData(');
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('\n}\n', start);
  return source.slice(start, end);
})();

const EXEMPT: Record<string, string> = {
  'hoko.copy_follows': '跟单关系属用户配置，重绑不应静默解除',
  ...CLOUD_REBIND_EXEMPT,
};

const accountScoped = Object.entries(snapshot.tables)
  .filter(([, t]) => 'exchange_account_id' in t.columns)
  .map(([name]) => name);

describe('rebind clear coverage: every account-scoped table must be accounted for', () => {
  test('the snapshot does contain account-scoped tables (the assertion itself is not vacuous)', () => {
    expect(accountScoped.length).toBeGreaterThan(5);
  });

  test.each(accountScoped)('%s', (table) => {
    const camel = table
      .replace(/^hoko\./, '')
      .replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
    const cleared = clearBody.includes(`.delete(${camel})`);
    const exempt = EXEMPT[table];
    if (exempt) {
      expect(
        cleared,
        `${table} 已登记豁免（${exempt}），却又出现在清理函数里`,
      ).toBe(false);
      return;
    }
    expect(
      cleared,
      `${table} 按 exchange_account_id 归属，却不在 clearExchangeOrderData 里：` +
        '重绑翻转环境后它会顶着新账户标记留在库里（去重键撞号会静默丢数据）。' +
        '要么补一条 delete，要么在本文件的 EXEMPT 里登记理由。',
    ).toBe(true);
  });
});

describe('rebind ends the position rounds with the positions', () => {
  const bodyOf = (fn: string) => {
    const start = source.indexOf(`async function ${fn}(`);
    expect(start).toBeGreaterThan(-1);
    return source.slice(start, source.indexOf('\n}\n', start));
  };
  test.each(['clearExchangeOrderData', 'dropAccountMirrors'])('%s', (fn) => {
    const body = bodyOf(fn);
    expect(body).toContain('.delete(perpPositions)');
    expect(body).toContain('endAccountPositionRounds(tx, exchangeAccountId)');
  });
});
