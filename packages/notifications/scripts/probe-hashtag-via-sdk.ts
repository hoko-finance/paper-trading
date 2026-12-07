import { notificationConfig } from '../src/config';
import {
  sendTelegramNotification,
  threadHashtag,
  warmTelegramOutbound,
} from '../src/telegram';

const cfg = notificationConfig().telegram;
if (!cfg) process.exit(1);
const CHAT = process.argv[2] ?? '7787197357';
const THREAD = 'order:7f3a9c21-4b5e-4d0a-9c31-8e2f6a1d0b77';
const TAG = threadHashtag(THREAD);

warmTelegramOutbound();
await new Promise((r) => setTimeout(r, 3_000));

const sent = await sendTelegramNotification(CHAT, {
  title: '止损已执行 · BTC-25DEC26-100000-C',
  body: '触发价 0.0259，已成交 0.01。\nOKX · cabec*****（模拟盘）',
  threadKey: THREAD,
});
if (!sent.ok) {
  console.error('发送失败:', sent.reason);
  process.exit(1);
}
console.log(`已发送 id=${sent.messageId}，期望标签 ${TAG}`);

const bare = String(sent.messageId).split(':').pop();
async function api(method: string, payload: unknown): Promise<unknown> {
  for (let i = 1; i <= 6; i++) {
    try {
      const r = await fetch(
        `https://api.telegram.org/bot${cfg?.botToken}/${method}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8000),
        },
      );
      return await r.json();
    } catch (e) {
      console.log(`  (第 ${i} 次失败: ${e instanceof Error ? e.name : '?'})`);
      if (i === 6) return { ok: false, description: 'all retries failed' };
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
}

const fwd = (await api('forwardMessage', {
  chat_id: CHAT,
  from_chat_id: CHAT,
  message_id: Number(bare),
})) as {
  ok: boolean;
  description?: string;
  result?: {
    message_id: number;
    text?: string;
    entities?: { type: string; offset: number; length: number }[];
  };
};

if (!fwd.ok || !fwd.result) {
  console.error('转发失败（拿不到 entities）:', fwd.description);
  process.exit(1);
}
console.log('\n转发回执里 Telegram 解析出的内容：');
console.log('  text     =', JSON.stringify(fwd.result.text));
console.log('  entities =', JSON.stringify(fwd.result.entities));

const blocks = (fwd.result as { rich_message?: { blocks?: unknown[] } })
  .rich_message?.blocks;
const rendered: string[] = [];
const walk = (n: unknown): void => {
  if (!n || typeof n !== 'object') return;
  const o = n as Record<string, unknown>;
  if (o.type === 'hashtag' && typeof o.text === 'string') rendered.push(o.text);
  for (const v of Object.values(o)) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') walk(v);
  }
};
(blocks ?? []).forEach(walk);
for (const e of fwd.result.entities ?? []) {
  if (e.type === 'hashtag') {
    rendered.push(
      (fwd.result?.text ?? '').slice(e.offset, e.offset + e.length),
    );
  }
}
console.log('\n=== 结论 ===');
console.log('  Telegram 认出的 hashtag:', rendered);
const ok = rendered.length === 1 && rendered[0] === TAG;
console.log(
  ok
    ? `  ✅ SDK 转义后标签仍被识别，且与 threadHashtag 一致（${TAG}）`
    : `  ❌ 对不上：期望 ${TAG}`,
);
await api('deleteMessage', {
  chat_id: CHAT,
  message_id: fwd.result.message_id,
});
process.exit(ok ? 0 : 1);
