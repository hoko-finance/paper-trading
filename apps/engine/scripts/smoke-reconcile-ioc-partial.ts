import { schema } from '@hoko/db';
import { and, eq, inArray, like, or } from 'drizzle-orm';
import { ConditionalExecutor } from '../src/conditional-orders/executor';
import { marketEnvFor, privateClientFor } from '../src/lib/clients';
import { db } from '../src/lib/db';
import { decStr, sleep } from '../src/lib/util';

const { exchangeAccounts, notifications, orders } = schema;
const SYMBOL = 'BTC-USDT-PERP';

let pass = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) pass++;
  else failed++;
  console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`);
}

const accountId = process.argv
  .find((a) => a.startsWith('--account='))
  ?.slice('--account='.length);
if (!accountId) {
  console.error(
    '需要 --account=<uuid>（凭据取自 exchange_accounts，不是 .env）',
  );
  process.exit(1);
}
const account = await db.query.exchangeAccounts.findFirst({
  where: eq(exchangeAccounts.id, accountId),
});
if (account?.exchange !== 'okx' || account.simulated !== true) {
  console.error('该账户行不是 okx 模拟盘（拒绝在实盘上运行）');
  process.exit(1);
}

const ref = {
  exchange: 'okx' as const,
  marketType: 'perp' as const,
  symbol: SYMBOL,
};
const client = privateClientFor(account);
const ex = new ConditionalExecutor();
const exAny = ex as any;

const RUN = `sk430${Date.now().toString(36)}`;
const localIds: string[] = [];
let opened = 0;

async function myLong(): Promise<number> {
  const positions = await client.getPositions('perp');
  return positions
    .filter((p) => p.ref.symbol === SYMBOL && p.side === 'long')
    .reduce((s, p) => s + Number(p.quantity), 0);
}

async function seedAttempt(
  clientOrderId: string,
  targetQty: number,
  exchangeOrderId?: string,
): Promise<string> {
  const [row] = await db
    .insert(orders)
    .values({
      userId: account!.userId,
      exchangeAccountId: account!.id,
      exchange: 'okx',
      simulated: true,
      marketType: 'perp',
      symbol: SYMBOL,
      clientOrderId,
      side: 'sell',
      type: 'market',
      timeInForce: 'ioc',
      reduceOnly: true,
      marginMode: 'cross',
      quantity: decStr(targetQty),
      status: 'pending',
      ...(exchangeOrderId ? { exchangeOrderId } : {}),
    })
    .returning({ id: orders.id });
  if (!row) throw new Error('seed failed');
  localIds.push(row.id);
  return row.id;
}

async function realIocClose(clientOrderId: string, qty: number) {
  const placed = await client.placeOrder({
    ref,
    side: 'sell',
    type: 'market',
    quantity: decStr(qty),
    timeInForce: 'ioc',
    reduceOnly: true,
    marginMode: 'cross',
    clientOrderId,
  });
  await sleep(1500);
  return readBack(placed.orderId);
}

async function readBack(orderId: string) {
  let last: unknown;
  for (let i = 0; i < 4; i++) {
    try {
      return await client.getOrder(ref, { orderId });
    } catch (e) {
      last = e;
      await sleep(1000);
    }
  }
  throw last;
}

function reconcileClose(attemptBase: string, qtyNow: number) {
  return exAny.placePerpCloseOrder(
    client,
    {
      row: { id: 'smoke', clientOrderId: attemptBase },
      account,
      attempt: 1,
      reason: 'smoke-430',
    },
    ref,
    qtyNow,
    { side: 'sell', type: 'market', tif: 'ioc', marginMode: 'cross' },
  );
}

try {
  if ((await myLong()) > 0) {
    console.error(`该账户在 ${SYMBOL} 上已有多仓，拒跑（不碰别人的仓位）`);
    process.exit(1);
  }
  const grid = await exAny.perpQtyGrid(ref, marketEnvFor('okx', true));
  if (!grid) throw new Error('取不到合约网格');
  const unit = Math.max(Number(grid.minBase), Number(grid.step));
  console.log(`网格 step=${grid.step} minBase=${grid.minBase} → 每份 ${unit}`);

  const open = await client.placeOrder({
    ref,
    side: 'buy',
    type: 'market',
    quantity: decStr(unit * 2),
    marginMode: 'cross',
    clientOrderId: `${RUN}o`,
  });
  await sleep(2000);
  const openFinal = await readBack(open.orderId);
  opened = Number(openFinal.filledQuantity);
  console.log(`开仓 ${openFinal.status} filled=${openFinal.filledQuantity}`);
  if (!(opened >= unit * 2 * 0.999)) throw new Error('开仓没吃满，放弃');

  console.log('\nA. 落库目标 2 份，交易所只吃到 1 份');
  const baseA = `${RUN}a`;
  const idA = await seedAttempt(`${baseA}r1`, unit * 2);
  const exA = await realIocClose(`${baseA}r1`, unit);
  check(
    '交易所那张 IOC 吃满 1 份',
    Number(exA.filledQuantity) >= unit * 0.999,
    `${exA.status} ${exA.filledQuantity}`,
  );
  const outA = await reconcileClose(baseA, unit);
  check('认回结果不是 placed', outA.ok === false, JSON.stringify(outA));
  check(
    '是可重试的 ioc_partial',
    outA.retriable === true && String(outA.error).startsWith('ioc_partial:'),
    outA.error,
  );
  const rowA = await db.query.orders.findFirst({ where: eq(orders.id, idA) });
  check(
    '本地行按交易所回写了单号与成交量',
    rowA?.exchangeOrderId === exA.orderId &&
      Number(rowA?.filledQuantity) >= unit * 0.999,
    `${rowA?.status} ${rowA?.filledQuantity}`,
  );

  console.log('\nB. 落库目标 1 份，交易所吃满 1 份');
  const baseB = `${RUN}b`;
  await seedAttempt(`${baseB}r1`, unit);
  const exB = await realIocClose(`${baseB}r1`, unit);
  const outB = await reconcileClose(baseB, unit);
  check(
    'placed',
    outB.ok === true && outB.placed === true,
    JSON.stringify(outB),
  );
  check('closeComplete === true', outB.closeComplete === true);
  check(
    'filledBase 等于交易所成交量',
    Number(outB.filledBase) === Number(exB.filledQuantity),
    `${outB.filledBase}`,
  );

  console.log('\nC. 本地已带交易所单号，目标 2 份（reconcile 不查单，走补查）');
  const baseC = `${RUN}c`;
  await seedAttempt(`${baseC}r1`, unit * 2, exB.orderId);
  const outC = await reconcileClose(baseC, unit);
  check(
    '按单号补查后判为没吃满',
    outC.ok === false && String(outC.error).startsWith('ioc_partial:'),
    JSON.stringify(outC),
  );

  await sleep(1500);
  const notes = await db
    .select({ key: notifications.dedupeKey, title: notifications.title })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, account.userId),
        inArray(
          notifications.dedupeKey,
          localIds.map((id) => `fill:${id}:${decStr(unit)}`),
        ),
      ),
    );
  check(
    '没吃满的两次各播了一条成交通知',
    notes.length === 2,
    notes.map((n) => n.title).join(' | '),
  );
} catch (e) {
  failed++;
  console.error('冒烟中断：', e);
} finally {
  try {
    const left = Math.min(await myLong(), opened);
    if (left > 1e-12) {
      await client.placeOrder({
        ref,
        side: 'sell',
        type: 'market',
        quantity: decStr(left),
        reduceOnly: true,
        marginMode: 'cross',
        clientOrderId: `${RUN}z`,
      });
      await sleep(1500);
    }
    console.log(`\n收尾：剩余自有多仓 ${decStr(await myLong())}`);
  } catch (e) {
    console.error('收尾平仓失败，请手动检查：', e);
  }
  if (localIds.length > 0) {
    await db
      .delete(notifications)
      .where(
        and(
          eq(notifications.userId, account.userId),
          or(
            ...localIds.map((id) =>
              like(notifications.dedupeKey, `fill:${id}:%`),
            ),
          ),
        ),
      );
    await db.delete(orders).where(inArray(orders.id, localIds));
  }
  await client.close().catch(() => {});
  console.log(`\n${pass} 通过 / ${failed} 失败`);
  process.exit(failed > 0 ? 1 : 0);
}
