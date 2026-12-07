import { schema } from '@hoko/db';
import { warmTelegramOutbound } from '@hoko/notifications';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { ConditionalExecutor } from '../src/conditional-orders/executor';
import { ConditionalOrderMonitor } from '../src/conditional-orders/monitor';
import {
  type AccountRow,
  getPublicClient,
  marketEnvFor,
} from '../src/lib/clients';
import { db } from '../src/lib/db';
import {
  legThreadKey,
  notifyConditionalFailed,
} from '../src/lib/notify-events';
import { PriceBus } from '../src/market-data/price-bus';

const {
  conditionalOrders,
  exchangeAccounts,
  notifications,
  orders,
  telegramThreadAnchors,
} = schema;

const HELD = 'BTC-25DEC26-100000-C';
const EXPIRY_TS = Date.UTC(2026, 11, 25, 8);

let pass = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) {
    pass++;
    console.log(`  ✅ ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const binding = await db.query.telegramBindings.findFirst({
  where: eq(schema.telegramBindings.enabled, true),
});
if (!binding) {
  console.error('没有启用中的 Telegram 绑定，外发那一半就测不了了');
  process.exit(1);
}
const accountRow = (await db.query.exchangeAccounts.findFirst({
  where: and(
    eq(exchangeAccounts.userId, binding.userId),
    eq(exchangeAccounts.exchange, 'okx'),
    eq(exchangeAccounts.simulated, true),
    eq(exchangeAccounts.status, 'active'),
  ),
})) as AccountRow | undefined;
if (!accountRow) {
  console.error('该用户没有绑定中的 OKX 模拟盘账户');
  process.exit(1);
}
const account = accountRow;
const userId = account.userId;
console.log(
  `=== 条件单通知冒烟 account=${account.id} user=${userId} telegram=${binding.displayName} ===\n`,
);

const srcRow = await db.query.orders.findFirst({
  where: and(
    eq(orders.exchangeAccountId, account.id),
    eq(orders.symbol, HELD),
    eq(orders.side, 'buy'),
    eq(orders.status, 'filled'),
  ),
});
if (!srcRow || !(Number(srcRow.filledQuantity) > 0)) {
  console.error(`找不到 ${HELD} 的已成交开仓单`);
  process.exit(1);
}
const src = srcRow;

const env = marketEnvFor('okx', account.simulated);
const chain = await getPublicClient('okx', env).getOptionChain(
  'BTC',
  EXPIRY_TS,
  'coin',
);
const held = chain.quotes.find((q) => q.ref.symbol === HELD);
if (!held?.markPrice) {
  console.error('取不到标记价');
  process.exit(1);
}
const mark = Number(held.markPrice);
const farPx = (Math.floor((mark * 2) / 0.0005) * 0.0005).toFixed(4);
const positions = await db.query.optionPositions.findMany({
  where: eq(schema.optionPositions.exchangeAccountId, account.id),
  columns: { symbol: true },
});
const heldSymbols = new Set(positions.map((p) => p.symbol));
const unheld = chain.quotes.find((q) => !heldSymbols.has(q.ref.symbol))?.ref
  .symbol;
if (!unheld) {
  console.error('链上找不到一个没持仓的合约');
  process.exit(1);
}
console.log(
  `标记价 ${mark.toFixed(6)}；挂单价 ${farPx}（2×，不会成交）；无持仓合约 ${unheld}\n`,
);

const created: string[] = [];
async function makeLeg(
  symbol: string,
  px: string,
  ownThread = false,
): Promise<string> {
  const [row] = await db
    .insert(conditionalOrders)
    .values({
      userId,
      exchangeAccountId: account.id,
      exchange: 'okx',
      marketType: 'option',
      symbol,
      kind: 'tp',
      status: 'active',
      sourceOrderId: src.id,
      ...(ownThread ? { groupId: crypto.randomUUID() } : {}),
      clientOrderId: `smk${Date.now().toString(36)}${Math.floor(
        Math.random() * 46656,
      )
        .toString(36)
        .padStart(3, '0')}`,
      spec: {
        kind: 'tp',
        trigger: { source: 'premium', direction: 'risesTo', price: px },
        execution: { type: 'limit', limitOffsetPct: '0' },
        ratioPct: '100',
        anchorPremium: String(mark),
      },
      expiresAt: new Date(EXPIRY_TS),
    })
    .returning({ id: conditionalOrders.id });
  if (!row) throw new Error('insert failed');
  created.push(row.id);
  return row.id;
}

async function fireLeg(
  monitor: ConditionalOrderMonitor,
  id: string,
  triggerPrice: number,
): Promise<void> {
  const row = await db.query.conditionalOrders.findFirst({
    where: eq(conditionalOrders.id, id),
  });
  if (!row) throw new Error('row gone');
  const m = monitor as unknown as {
    tracked: Map<string, unknown>;
    fire(
      t: unknown,
      a: AccountRow,
      ctx: { triggerPrice: number; observed: number },
    ): void;
    inflight: Set<Promise<void>>;
  };
  const t = {
    row,
    state: row.state ?? {},
    unsubs: [],
    executing: false,
    lastStatePersist: 0,
    cycleAttempts: 0,
    rearms: 0,
    rearmUntil: 0,
    entryWaits: 0,
  };
  m.tracked.set(id, t);
  m.fire(t, account, { triggerPrice, observed: triggerPrice });
}

async function waitForAnchor(
  threadKey: string | undefined,
  timeoutMs = 60_000,
) {
  if (!threadKey) return undefined;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await db.query.telegramThreadAnchors.findFirst({
      where: eq(telegramThreadAnchors.threadKey, threadKey),
    });
    if (row || Date.now() > deadline) return row;
    await sleep(500);
  }
}

async function notesFor(prefix: string) {
  return db.query.notifications.findMany({
    where: and(
      eq(notifications.userId, userId),
      like(notifications.dedupeKey, `${prefix}%`),
    ),
    orderBy: (t, { desc }) => desc(t.createdAt),
  });
}

warmTelegramOutbound();
await new Promise((r) => setTimeout(r, 3_000));

const bus = new PriceBus();
const executor = new ConditionalExecutor();
const monitor = new ConditionalOrderMonitor(bus, executor);

console.log(
  '【场景 1】触发 → 真的挂出一张委托 → 应收到「已执行」，且不再有「正在执行」',
);
const okId = await makeLeg(HELD, farPx);
await fireLeg(monitor, okId, Number(farPx));
for (let i = 0; i < 60; i++) {
  const r = await db.query.conditionalOrders.findFirst({
    where: eq(conditionalOrders.id, okId),
    columns: { status: true, triggeredOrderId: true, error: true },
  });
  if (r && r.status !== 'active' && r.status !== 'triggered') break;
  await sleep(1_000);
}
const okRow = await db.query.conditionalOrders.findFirst({
  where: eq(conditionalOrders.id, okId),
});
check(
  '条件单收口为 done',
  okRow?.status === 'done',
  `status=${okRow?.status} error=${okRow?.error ?? '-'}`,
);
check('回填了代发订单号', Boolean(okRow?.triggeredOrderId));

const doneNotes = await notesFor(`tpsl:done:${okId}:`);
check(
  '恰好一条「已执行」通知',
  doneNotes.length === 1,
  `实际 ${doneNotes.length} 条`,
);
if (doneNotes[0]) {
  console.log(`     标题：${doneNotes[0].title}`);
  console.log(`     正文：${doneNotes[0].body?.replace(/\n/g, ' / ')}`);
  check(
    '文案说「已挂出」而不是「已成交」（GTC 限价腿受理≠成交）',
    doneNotes[0].body?.includes('委托已挂出') === true,
  );
  check(
    '正文带触发价',
    doneNotes[0].body?.includes(`触发价 ${Number(farPx)}`) === true,
  );
  check(
    '正文带账户行（含模拟盘标注）',
    doneNotes[0].body?.includes('（模拟盘）') === true,
  );
}
const okThread = okRow ? legThreadKey(okRow) : undefined;
const okAnchor = okThread ? await waitForAnchor(okThread) : undefined;
check(
  '「已执行」真的投递出去了（锚点行 = 投递成功的物证）',
  Boolean(okAnchor),
  okAnchor
    ? `${okThread} → msg ${okAnchor.messageId}`
    : `${okThread ?? '算不出归组键'} 没有锚点`,
);

const legacy = (await notesFor(`tpsl:${okId}:`)).length;
check('没有产生旧口径的「正在执行」通知', legacy === 0, `实际 ${legacy} 条`);
for (const n of await notesFor(`tpsl:fail:${okId}:`)) {
  console.log(`     （失败分支）${n.title} | ${n.body?.replace(/\n/g, ' / ')}`);
  check(
    '拒因不在白名单时只出通用文案，不泄上游原文',
    n.body?.includes('交易所未接受这笔委托') === true,
  );
}

if (okRow?.triggeredOrderId) {
  const placed = await db.query.orders.findFirst({
    where: eq(orders.id, okRow.triggeredOrderId),
  });
  if (placed) {
    const outcome = await executor.cancelLocalOrder(
      account,
      placed,
      'canceled',
    );
    check(
      '挂出去的委托已撤回',
      outcome !== 'failed',
      `cancel=${outcome} px=${placed.price} qty=${placed.quantity}`,
    );
  }
}

console.log('\n【场景 2】无持仓 → 软失败重试 5 次（≈82s）→ 只在耗尽时发一条');
const failId = await makeLeg(unheld, farPx, true);
await fireLeg(monitor, failId, Number(farPx));
let notifiedEarly = 0;
const deadline = Date.now() + 180_000;
let failNotes = await notesFor(`tpsl:fail:${failId}:`);
while (Date.now() < deadline) {
  await sleep(5_000);
  const r = await db.query.conditionalOrders.findFirst({
    where: eq(conditionalOrders.id, failId),
    columns: { status: true, error: true },
  });
  failNotes = await notesFor(`tpsl:fail:${failId}:`);
  if (failNotes.length > 0) break;
  if (r?.status === 'triggered') notifiedEarly += failNotes.length;
}
check(
  '重试期间一条都不发',
  notifiedEarly === 0,
  `重试中发出 ${notifiedEarly} 条`,
);
check(
  '重试耗尽后恰好一条「执行失败」',
  failNotes.length === 1,
  `实际 ${failNotes.length} 条`,
);
if (failNotes[0]) {
  console.log(`     标题：${failNotes[0].title}`);
  console.log(`     正文：${failNotes[0].body?.replace(/\n/g, ' / ')}`);
  check(
    '原因走白名单文案，不是内部码',
    failNotes[0].body?.includes('未找到对应持仓') === true,
  );
  check(
    '正文带触发价（同合约多条腿时的唯一分辨依据）',
    failNotes[0].body?.includes(`触发价 ${Number(farPx)}`) === true,
  );
  check(
    '说明系统仍在监控（腿回到 active）',
    failNotes[0].body?.includes('仍在监控') === true,
  );
}
const failRow = await db.query.conditionalOrders.findFirst({
  where: eq(conditionalOrders.id, failId),
  columns: {
    status: true,
    error: true,
    groupId: true,
    sourceOrderId: true,
    marketType: true,
    exchangeAccountId: true,
    symbol: true,
  },
});
const failThread = failRow ? legThreadKey(failRow) : undefined;
const failAnchor = await waitForAnchor(failThread);
check(
  '「执行失败」真的投递出去了',
  Boolean(failAnchor),
  failAnchor
    ? `${failThread} → msg ${failAnchor.messageId}`
    : `${failThread} 没有锚点`,
);
check(
  '两条腿分属两笔，不共用一条回复链',
  failThread !== okThread,
  `${okThread} vs ${failThread}`,
);
check(
  '腿回到 active 继续守（软失败不写 failed）',
  failRow?.status === 'active',
  `status=${failRow?.status} error=${failRow?.error}`,
);

console.log('\n【场景 2b】腿自己再触发一次 → 再失败一次 → 窗口内不该再发');
const rearmDeadline = Date.now() + 60_000;
let retriggered = false;
while (Date.now() < rearmDeadline) {
  const r = await db.query.conditionalOrders.findFirst({
    where: eq(conditionalOrders.id, failId),
    columns: { status: true },
  });
  if (r?.status === 'triggered') {
    retriggered = true;
    break;
  }
  await sleep(2_000);
}
if (!retriggered) {
  console.log('  ⏭️  60s 内没等到自然重触发（行情未推送），本场景跳过');
} else {
  console.log('  … 已自然重触发，等这一轮 5 次重试跑完（≈82s）');
  const secondDeadline = Date.now() + 180_000;
  while (Date.now() < secondDeadline) {
    await sleep(5_000);
    const r = await db.query.conditionalOrders.findFirst({
      where: eq(conditionalOrders.id, failId),
      columns: { status: true },
    });
    if (r?.status !== 'triggered') break;
  }
  const after = await notesFor(`tpsl:fail:${failId}:`);
  check(
    '第二轮触发+失败没有再发一条（30 分钟窗口生效）',
    after.length === 1,
    `实际 ${after.length} 条`,
  );
}

console.log(
  '\n【场景 3】30 分钟抑制窗口（判据在 notifications 表，不是内存计时器）',
);
const failLeg = await db.query.conditionalOrders.findFirst({
  where: eq(conditionalOrders.id, failId),
});
if (!failLeg) throw new Error('leg gone');

const emitFail = async (revision: number) => {
  await notifyConditionalFailed({
    userId,
    conditionalId: failId,
    revision,
    kind: 'tp',
    symbol: unheld,
    reason: 'close_locked',
    keepMonitoring: true,
    account: {
      exchange: account.exchange,
      apiKeyMasked: account.apiKeyMasked,
      simulated: account.simulated,
    },
  });
  return (await notesFor(`tpsl:fail:${failId}:`)).length;
};
check('窗口内再次失败：不新增', (await emitFail(99)) === 1);

await db
  .update(notifications)
  .set({ createdAt: sql`now() - interval '31 minutes'` })
  .where(
    and(
      eq(notifications.userId, userId),
      like(notifications.dedupeKey, `tpsl:fail:${failId}:%`),
    ),
  );
check('窗口过期后：再发得出去', (await emitFail(98)) === 2);
check('新的一条重新起窗口，紧接着又被抑制', (await emitFail(97)) === 2);

console.log('\n【清理】');
const delNotes = await db
  .delete(notifications)
  .where(
    and(
      eq(notifications.userId, userId),
      sql`(${notifications.dedupeKey} like ${`tpsl:done:${okId}:%`} or ${notifications.dedupeKey} like ${`tpsl:fail:${okId}:%`} or ${notifications.dedupeKey} like ${`tpsl:fail:${failId}:%`})`,
    ),
  )
  .returning({ id: notifications.id });
console.log(`  删除测试通知 ${delNotes.length} 条`);
await db
  .update(conditionalOrders)
  .set({ status: 'canceled', error: 'smoke_cleanup' })
  .where(eq(conditionalOrders.id, failId));
await db
  .update(conditionalOrders)
  .set({ error: 'smoke_cleanup' })
  .where(eq(conditionalOrders.id, okId));
console.log(`  条件单已收口：${created.join(', ')}`);
const delAnchors = await db
  .delete(telegramThreadAnchors)
  .where(
    inArray(
      telegramThreadAnchors.threadKey,

      [okThread, failThread].filter((k): k is string => !!k),
    ),
  )
  .returning({ threadKey: telegramThreadAnchors.threadKey });
console.log(`  删除锚点 ${delAnchors.length} 行`);

console.log(`\n=== ${pass} 通过 / ${failed} 失败 ===`);
process.exit(failed > 0 ? 1 : 0);
