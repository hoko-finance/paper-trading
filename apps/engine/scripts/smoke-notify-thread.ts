import { schema } from '@hoko/db';
import {
  emitNotification,
  threadHashtag,
  warmTelegramOutbound,
} from '@hoko/notifications';
import { and, eq, like } from 'drizzle-orm';
import { db } from '../src/lib/db';

const { notifications, telegramThreadAnchors } = schema;

const RUN = Date.now().toString(36);
const THREAD = `order:smoke-${RUN}`;
const OTHER_THREAD = `order:smoke-${RUN}-b`;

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

const binding = await db.query.telegramBindings.findFirst({
  where: eq(schema.telegramBindings.enabled, true),
});
if (!binding) {
  console.error('没有启用中的 Telegram 绑定');
  process.exit(1);
}
const { userId, chatId } = binding;
console.log(`=== 通知回复链冒烟 chat=${chatId} thread=${THREAD} ===\n`);

const anchorRow = async (thread = THREAD) =>
  db.query.telegramThreadAnchors.findFirst({
    where: and(
      eq(telegramThreadAnchors.chatId, chatId),
      eq(telegramThreadAnchors.threadKey, thread),
    ),
  });

warmTelegramOutbound();
await new Promise((r) => setTimeout(r, 3_000));

let seq = 0;
async function emit(title: string, body: string, thread = THREAD) {
  seq += 1;
  return emitNotification(db, {
    userId,
    category: 'fill',
    render: () => ({ title: `【链 ${seq}】${title}`, body }),
    url: '/options',
    dedupeKey: `smoke-thread:${RUN}:${seq}`,
    threadKey: thread,
  });
}

const ACC = 'OKX · cabec*****（模拟盘）';

console.log('【1】第一条通知自己成为锚点');
await emit('已成交 · BTC-25DEC26-100000-C', `期权买入 0.01 @ 0.0347\n${ACC}`);
const a1 = await anchorRow();
check('锚点行已落库', Boolean(a1), `message_id=${a1?.messageId}`);

console.log('\n【2】同组后续通知真的挂上了锚点');
await emit(
  '止损已执行 · BTC-25DEC26-100000-C',
  `触发价 0.0259，已成交 0.01。\n${ACC}`,
);
await emit('已成交 · BTC-25DEC26-100000-C', `期权卖出 0.01 @ 0.0261\n${ACC}`);
const a2 = await anchorRow();
check(
  '锚点没有被后面两条覆盖（on conflict do nothing = 第一条获胜）',
  a2?.messageId === a1?.messageId,
  `${a1?.messageId} → ${a2?.messageId}`,
);
const tagged = await db.query.notifications.findMany({
  where: and(
    eq(notifications.userId, userId),
    like(notifications.dedupeKey, `smoke-thread:${RUN}:%`),
  ),
});
const tag = threadHashtag(THREAD);
check(
  '每条通知的归组标签一致且形状合法',
  tag.match(/^#hoko_[0-9a-f]{8}$/) !== null && tagged.length >= 3,
  `${tag}（${tagged.length} 条）`,
);

console.log('\n【3】另一笔订单另起一条线，互不干扰');
await emit(
  '已成交 · ETH-25DEC26-4000-C',
  `期权买入 0.1 @ 0.0512\n${ACC}`,
  OTHER_THREAD,
);
const b1 = await anchorRow(OTHER_THREAD);
check(
  '另一笔有自己的锚点',
  Boolean(b1) && b1?.messageId !== a1?.messageId,
  `${b1?.messageId}`,
);

console.log('\n【4】锚点消息被删 → 消息照常送达（只是没有引用块）');
await db
  .update(telegramThreadAnchors)
  .set({ messageId: `${chatId}:1` })
  .where(
    and(
      eq(telegramThreadAnchors.chatId, chatId),
      eq(telegramThreadAnchors.threadKey, THREAD),
    ),
  );
const beforeDead = (
  await db.query.notifications.findMany({
    where: and(
      eq(notifications.userId, userId),
      like(notifications.dedupeKey, `smoke-thread:${RUN}:%`),
    ),
  })
).length;
await emit(
  '止损执行失败 · BTC-25DEC26-100000-C',
  `锚点已失效，这条应当照常送达、只是没有引用块。\n${ACC}`,
);
const afterDead = (
  await db.query.notifications.findMany({
    where: and(
      eq(notifications.userId, userId),
      like(notifications.dedupeKey, `smoke-thread:${RUN}:%`),
    ),
  })
).length;
check(
  '引用目标不存在时消息不丢（allow_sending_without_reply）',
  afterDead === beforeDead + 1,
  `${beforeDead} → ${afterDead}`,
);
const dead = await anchorRow();
check(
  '死锚点保持原样（SDK 分辨不出降级，故不清理——由 hashtag 兜底）',
  dead?.messageId === `${chatId}:1`,
  `message_id=${dead?.messageId}`,
);

console.log('\n【清理】');
const delN = await db
  .delete(notifications)
  .where(
    and(
      eq(notifications.userId, userId),
      like(notifications.dedupeKey, `smoke-thread:${RUN}:%`),
    ),
  )
  .returning({ id: notifications.id });
const delA = await db
  .delete(telegramThreadAnchors)
  .where(like(telegramThreadAnchors.threadKey, `order:smoke-${RUN}%`))
  .returning({ threadKey: telegramThreadAnchors.threadKey });
console.log(`  删除通知 ${delN.length} 条、锚点 ${delA.length} 行`);
console.log(`
—— 到 Telegram 里看 ——
  【链 1】是锚点；【链 2】【链 3】应当带引用块指向它
  【链 4】是另一笔，独立无引用
  【链 5】锚点失效 → 没有引用块，但消息在
  每条末尾都应有可点击的 ${tag}`);
console.log(`\n=== ${pass} 通过 / ${failed} 失败 ===`);
process.exit(failed > 0 ? 1 : 0);
