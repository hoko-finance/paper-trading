import { randomBytes } from 'node:crypto';
import { schema } from '@hoko/db';
import {
  nt,
  resolveUserLang,
  startTelegramInbound,
  type TelegramChatContext,
  type TelegramInbound,
  telegramBotUserName,
  telegramConfigured,
  telegramDeepLink,
  telegramInboundMode,
} from '@hoko/notifications';
import type { TelegramLinkCode, TelegramStatus } from '@hoko/schemas';
import { and, eq } from 'drizzle-orm';
import { db } from './db';
import { extendLock } from './lock';
import { latestPreferences } from './notifications';
import { redis } from './redis';

const { telegramBindings } = schema;

const LINK_CODE_TTL_MS = 10 * 60_000;
const LINK_CODE_PREFIX = 'tg:link:';

function generateCode(): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  return [...randomBytes(12)].map((b) => alphabet.charAt(b % 32)).join('');
}

export async function issueTelegramLinkCode(
  userId: string,
): Promise<TelegramLinkCode> {
  const code = generateCode();
  await redis.set(
    `${LINK_CODE_PREFIX}${code}`,
    userId,
    'PX',
    LINK_CODE_TTL_MS,
    'NX',
  );
  return {
    code,
    deepLink: telegramDeepLink(code),
    botUserName: telegramBotUserName(),
    expiresAt: new Date(Date.now() + LINK_CODE_TTL_MS).toISOString(),
  };
}

async function burnCode(code: string): Promise<string | null> {
  const key = `${LINK_CODE_PREFIX}${code}`;
  try {
    return await redis.getdel(key);
  } catch {
    const userId = await redis.get(key);
    if (userId) await redis.del(key);
    return userId;
  }
}

export async function telegramStatusFor(
  userId: string,
): Promise<TelegramStatus> {
  const rows = telegramConfigured()
    ? await db.query.telegramBindings.findMany({
        where: eq(telegramBindings.userId, userId),
      })
    : [];
  return {
    configured: telegramConfigured(),
    botUserName: telegramBotUserName(),
    bindings: rows.map((row) => ({
      id: row.id,
      displayName: row.displayName,
      chatType: row.chatType,
      enabled: row.enabled,
      createdAt: row.createdAt.toISOString(),
      lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
    })),
  };
}

export async function setTelegramBindingEnabled(
  userId: string,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  const updated = await db
    .update(telegramBindings)
    .set({
      enabled,
      ...(enabled ? { failureCount: 0, lastErrorAt: null } : {}),
    })
    .where(
      and(eq(telegramBindings.userId, userId), eq(telegramBindings.id, id)),
    )
    .returning({ id: telegramBindings.id });
  return updated.length > 0;
}

export async function deleteTelegramBinding(
  userId: string,
  id: string,
): Promise<boolean> {
  const deleted = await db
    .delete(telegramBindings)
    .where(
      and(eq(telegramBindings.userId, userId), eq(telegramBindings.id, id)),
    )
    .returning({ id: telegramBindings.id });
  return deleted.length > 0;
}

const HELP_TEXT = [
  '这是 Hoko 的通知机器人。',
  '要接收通知，请在 Hoko 网页版的「通知中心 → Telegram 通知」里点「绑定 Telegram」，',
  '再点那里给出的链接回到这个对话即可。',
  '',
  'This is the Hoko notification bot.',
  'To receive notifications, open Notifications → Telegram in the Hoko web app,',
  'tap “Link Telegram”, then follow the link it gives you back to this chat.',
  '',
  '可用命令 / Commands:',
  '/status — 查看本会话的绑定状态 / show this chat’s link status',
  '/stop — 解除本会话的绑定 / unlink this chat',
].join('\n');

async function handleLink(
  ctx: TelegramChatContext,
  code: string,
): Promise<string> {
  const userId = await burnCode(code.trim().toUpperCase());
  if (!userId) return staleCodeReply(ctx);
  const preferences = (await latestPreferences(userId)) ?? {};
  await db
    .insert(telegramBindings)
    .values({
      userId,
      chatId: ctx.chatId,
      chatType: ctx.chatType,
      telegramUserId: ctx.telegramUserId,
      displayName: ctx.displayName,
      preferences,
      enabled: true,
    })
    .onConflictDoUpdate({
      target: telegramBindings.chatId,
      set: {
        userId,
        chatType: ctx.chatType,
        telegramUserId: ctx.telegramUserId,
        displayName: ctx.displayName,
        preferences,
        enabled: true,
        failureCount: 0,
        lastErrorAt: null,
      },
    });
  return nt(
    await resolveUserLang(db, userId),
    'tg-linked-fill-reports-tp-sl-triggers',
  );
}

async function staleCodeReply(ctx: TelegramChatContext): Promise<string> {
  const row = await db.query.telegramBindings.findFirst({
    where: eq(telegramBindings.chatId, ctx.chatId),
  });
  if (!row) {
    return [
      '此验证码已失效（有效期 10 分钟，且只能用一次），当前对话也还未绑定。请回到 Hoko 重新获取。',
      'This code has expired (valid for 10 minutes, single use) and this chat is not linked. Get a new one in Hoko.',
    ].join('\n\n');
  }
  const lang = await resolveUserLang(db, row.userId);
  return row.enabled
    ? nt(lang, 'tg-code-already-used-chat-linked-nothing')
    : nt(lang, 'tg-code-already-used-chat-linked-but');
}

async function handleUnlink(ctx: TelegramChatContext): Promise<string> {
  const before = await db.query.telegramBindings.findFirst({
    where: eq(telegramBindings.chatId, ctx.chatId),
  });
  const deleted = await db
    .delete(telegramBindings)
    .where(eq(telegramBindings.chatId, ctx.chatId))
    .returning({ id: telegramBindings.id });
  if (deleted.length === 0) {
    return [
      '这个对话本来就没有绑定任何 Hoko 账户。',
      'This chat is not linked to any Hoko account.',
    ].join('\n\n');
  }
  return nt(
    await resolveUserLang(db, before?.userId ?? ''),
    'tg-unlinked-chat-no-longer-receive-hoko',
  );
}

async function handleStatus(ctx: TelegramChatContext): Promise<string> {
  const row = await db.query.telegramBindings.findFirst({
    where: eq(telegramBindings.chatId, ctx.chatId),
  });
  if (!row) {
    return `这个对话尚未绑定 Hoko 账户。 / This chat is not linked to a Hoko account.\n\n${HELP_TEXT}`;
  }
  const lang = await resolveUserLang(db, row.userId);
  return row.enabled
    ? nt(lang, 'tg-linked-delivering-send-stop-unlink')
    : nt(lang, 'tg-linked-but-delivery-currently-off-may');
}

const POLLING_LOCK_KEY = 'lock:telegram-poll:leader';

const POLLING_LOCK_TTL_MS = 45_000;
const POLLING_LOCK_RENEW_MS = 15_000;

const LEADER_RETRY_MS = 30_000;

export const telegramLeaderDeps = {
  startInbound: startTelegramInbound,
  configured: telegramConfigured,
  inboundMode: telegramInboundMode,
  lockTtlMs: POLLING_LOCK_TTL_MS,
  renewMs: POLLING_LOCK_RENEW_MS,
  retryMs: LEADER_RETRY_MS,
};

let inbound: TelegramInbound | null = null;
let renewTimer: ReturnType<typeof setInterval> | null = null;
let retryTimer: ReturnType<typeof setInterval> | null = null;
let leaderToken: string | null = null;
let stopping = false;
let starting = false;

const handlers = {
  onLink: handleLink,
  onStartWithoutCode: async () => HELP_TEXT,
  onUnlink: handleUnlink,
  onStatus: handleStatus,
};

export async function startTelegramBot(): Promise<void> {
  if (!telegramLeaderDeps.configured()) return;
  stopping = false;
  await tryStartInbound();
  if (telegramLeaderDeps.inboundMode() === 'polling' && !retryTimer) {
    retryTimer = setInterval(() => {
      void tryStartInbound();
    }, telegramLeaderDeps.retryMs);
    retryTimer.unref?.();
  }
}

async function tryStartInbound(): Promise<void> {
  if (inbound || starting || stopping || !telegramLeaderDeps.configured()) {
    return;
  }
  const mode = telegramLeaderDeps.inboundMode();
  let myToken: string | null = null;

  if (mode === 'polling') {
    const token = await acquirePollingLeadership();
    if (!token) return;
    leaderToken = token;
    myToken = token;
    startRenewTimer();
  }

  starting = true;
  try {
    const started = await telegramLeaderDeps.startInbound(handlers);
    if (!started) {
      await stopInbound();
      return;
    }
    if (stopping || (myToken !== null && leaderToken !== myToken)) {
      await started.stop().catch(() => undefined);
      console.warn(
        '[telegram] leadership lost during startup, inbound discarded',
      );
      return;
    }
    inbound = started;
    console.log(`[telegram] bot started mode=${started.mode}`);
  } catch (error) {
    await stopInbound();
    console.error(
      '[telegram] failed to start bot:',
      error instanceof Error ? error.message : error,
    );
  } finally {
    starting = false;
  }
}

function startRenewTimer(): void {
  if (renewTimer) return;
  renewTimer = setInterval(() => {
    void renewPollingLeadership();
  }, telegramLeaderDeps.renewMs);
  renewTimer.unref?.();
}

export async function stopTelegramBot(): Promise<void> {
  stopping = true;
  if (retryTimer) {
    clearInterval(retryTimer);
    retryTimer = null;
  }
  await stopInbound();
}

async function stopInbound(): Promise<void> {
  if (renewTimer) {
    clearInterval(renewTimer);
    renewTimer = null;
  }
  const current = inbound;
  inbound = null;
  if (current) await current.stop().catch(() => undefined);
  await releaseLeadership();
}

export function telegramWebhookHandler(): TelegramInbound | null {
  return inbound?.mode === 'webhook' ? inbound : null;
}

async function acquirePollingLeadership(): Promise<string | null> {
  const token = randomBytes(16).toString('hex');
  const ok = await redis
    .set(POLLING_LOCK_KEY, token, 'PX', telegramLeaderDeps.lockTtlMs, 'NX')
    .catch(() => null);
  return ok ? token : null;
}

async function renewPollingLeadership(): Promise<void> {
  if (!leaderToken) return;
  const renewed = await extendLock(
    POLLING_LOCK_KEY,
    leaderToken,
    telegramLeaderDeps.lockTtlMs,
  );
  if (renewed) return;
  console.warn('[telegram] lost polling leadership, stopping inbound');
  await stopInbound();
}

async function releaseLeadership(): Promise<void> {
  const token = leaderToken;
  leaderToken = null;
  if (!token) return;
  const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
  await redis.eval(RELEASE, 1, POLLING_LOCK_KEY, token).catch(() => undefined);
}
