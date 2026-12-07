import { createHash } from 'node:crypto';
import type { TelegramMessage } from '@chat-adapter/telegram';
import { createTelegramAdapter } from '@chat-adapter/telegram';
import type { Content, PostableAst } from 'chat';
import { Chat, link, paragraph, root, strong, text } from 'chat';
import { absoluteUrl, notificationConfig, telegramLinkable } from './config';
import { withSendDeadline } from './deadline';
import { DEFAULT_NOTIFY_LANG, type NotifyLang, nt } from './i18n';
import { createMemoryState } from './memory-state';

export interface TelegramChatContext {
  chatId: string;
  chatType: 'private' | 'group' | 'supergroup' | 'channel';
  telegramUserId: string | null;
  displayName: string | null;
}

export interface TelegramInboundHandlers {
  onLink(ctx: TelegramChatContext, code: string): Promise<string>;
  onStartWithoutCode(ctx: TelegramChatContext): Promise<string>;
  onUnlink(ctx: TelegramChatContext): Promise<string>;
  onStatus(ctx: TelegramChatContext): Promise<string>;
}

export interface TelegramNotificationMessage {
  title: string;
  body?: string | undefined;
  lang?: NotifyLang | undefined;
  url?: string | undefined;
  threadKey?: string | undefined;
}

export type TelegramSendOutcome =
  | {
      ok: true;
      messageId: string;
    }
  | {
      ok: false;
      dead: boolean;
      reason: string;
    };

export function telegramConfigured(): boolean {
  return notificationConfig().telegram !== null;
}

export function telegramBotUserName(): string | null {
  const configured = notificationConfig().telegram?.botUserName;
  if (configured) return configured;
  const resolved = inboundAdapter?.userName;
  return resolved && resolved !== 'bot' ? resolved : null;
}

export function telegramInboundMode(): 'webhook' | 'polling' | null {
  const config = notificationConfig().telegram;
  if (!config) return null;
  return config.webhookUrl ? 'webhook' : 'polling';
}

export function telegramDeepLink(code: string): string | null {
  const userName = telegramBotUserName();
  return userName
    ? `https://t.me/${userName}?start=${encodeURIComponent(code)}`
    : null;
}

function buildChat(mode: 'webhook' | 'polling') {
  const telegram = notificationConfig().telegram;
  if (!telegram) throw new Error('telegram not configured');
  const adapter = createTelegramAdapter({
    botToken: telegram.botToken,
    mode,
    userName: telegram.botUserName ?? '',
    ...(telegram.webhookSecret ? { secretToken: telegram.webhookSecret } : {}),
    ...(telegram.webhookSecret ? {} : { allowUnverifiedWebhooks: true }),
  });
  const chat = new Chat({
    userName: telegram.botUserName ?? 'hoko',
    adapters: { telegram: adapter },
    state: createMemoryState(),
    dedupeTtlMs: 600_000,
  });
  return { chat, adapter };
}

type BotChat = ReturnType<typeof buildChat>['chat'];

let outboundChat: BotChat | null = null;
let outboundReady: Promise<void> | null = null;
const inboundChat: BotChat | null = null;
let inboundAdapter: ReturnType<typeof buildChat>['adapter'] | null = null;

async function postingChat(): Promise<BotChat> {
  if (inboundChat) return inboundChat;
  if (!outboundChat) {
    outboundChat = buildChat('webhook').chat;
    outboundReady = outboundChat.initialize();
  }
  await outboundReady?.catch(() => undefined);
  return outboundChat;
}

export function threadHashtag(threadKey: string): string {
  return `#hoko_${createHash('sha256').update(threadKey).digest('hex').slice(0, 8)}`;
}

export function renderMessage(
  message: TelegramNotificationMessage,
): PostableAst {
  const blocks: Content[] = [paragraph([strong([text(message.title)])])];
  if (message.body) blocks.push(paragraph(withLineBreaks(message.body)));
  if (telegramLinkable()) {
    blocks.push(
      paragraph([
        link(absoluteUrl(message.url), [
          text(nt(message.lang ?? DEFAULT_NOTIFY_LANG, 'tg-view-hoko')),
        ]),
      ]),
    );
  }
  if (message.threadKey) {
    blocks.push(paragraph([text(threadHashtag(message.threadKey))]));
  }
  return { ast: root(blocks) };
}

function withLineBreaks(body: string): Content[] {
  const nodes: Content[] = [];
  body.split('\n').forEach((line, i) => {
    if (i > 0) nodes.push({ type: 'break' });
    nodes.push(text(line));
  });
  return nodes;
}

function classify(error: unknown): { dead: boolean; reason: string } {
  const code = (error as { code?: string } | null)?.code;
  const reason = error instanceof Error ? error.message : String(error);
  if (code === 'PERMISSION_DENIED' || code === 'NOT_FOUND') {
    return { dead: true, reason };
  }
  if (code === 'VALIDATION_ERROR') {
    const lowered = reason.toLowerCase();
    const dead =
      lowered.includes('chat not found') ||
      lowered.includes('user is deactivated') ||
      lowered.includes('bot was blocked') ||
      lowered.includes('bot was kicked') ||
      lowered.includes('upgraded to a supergroup');
    return { dead, reason };
  }
  return { dead: false, reason };
}

export function warmTelegramOutbound(): void {
  if (!telegramConfigured()) return;
  void postingChat().catch(() => undefined);
}

export async function sendTelegramNotification(
  chatId: string,
  message: TelegramNotificationMessage,
  options: {
    replyToMessageId?: string | undefined;
  } = {},
): Promise<TelegramSendOutcome> {
  if (!telegramConfigured()) {
    return { ok: false, dead: false, reason: 'telegram_not_configured' };
  }
  try {
    const sent = await withSendDeadline(
      (async () => {
        const thread = (await postingChat()).thread(`telegram:${chatId}`);
        const payload = renderMessage(message);
        return options.replyToMessageId
          ? await thread.reply(options.replyToMessageId, payload)
          : await thread.post(payload);
      })(),
      'telegram_send',
    );
    return { ok: true, messageId: sent.id };
  } catch (error) {
    return { ok: false, ...classify(error) };
  }
}

export interface TelegramInbound {
  handleWebhook(request: Request): Promise<Response>;
  mode: 'webhook' | 'polling';
  stop(): Promise<void>;
}

function contextOf(raw: unknown): TelegramChatContext | null {
  const message = raw as TelegramMessage | undefined;
  const chat = message?.chat;
  if (!chat) return null;
  const from = message?.from;
  const displayName =
    from?.username ??
    [from?.first_name, from?.last_name].filter(Boolean).join(' ') ??
    null;
  return {
    chatId: String(chat.id),
    chatType: chat.type,
    telegramUserId: from ? String(from.id) : null,
    displayName: displayName || null,
  };
}

export async function startTelegramInbound(
  handlers: TelegramInboundHandlers,
): Promise<TelegramInbound | null> {
  const config = notificationConfig().telegram;
  if (!config) return null;

  const mode = telegramInboundMode() ?? 'polling';
  if (mode === 'webhook' && !config.webhookSecret) {
    throw new Error(
      'TELEGRAM_WEBHOOK_SECRET_TOKEN is required when TELEGRAM_WEBHOOK_URL is set',
    );
  }
  const { chat, adapter } = buildChat(mode);
  inboundAdapter = adapter;

  const reply = async (
    raw: unknown,
    run: (ctx: TelegramChatContext) => Promise<string>,
  ): Promise<string> => {
    const ctx = contextOf(raw);
    if (!ctx) {
      return '无法识别这个会话，请在与 Bot 的私聊里重试。 / Could not identify this chat — try again in a direct message with the bot.';
    }
    try {
      return await run(ctx);
    } catch (error) {
      console.error(
        '[telegram] handler failed:',
        error instanceof Error ? error.stack : error,
      );
      return '处理失败，请稍后再试。 / Something went wrong, please try again shortly.';
    }
  };

  chat.onSlashCommand('/start', async (event) => {
    const code = event.text.trim();
    const answer = await reply(event.raw, (ctx) =>
      code ? handlers.onLink(ctx, code) : handlers.onStartWithoutCode(ctx),
    );
    await event.channel.post(answer);
  });

  chat.onSlashCommand('/stop', async (event) => {
    await event.channel.post(await reply(event.raw, handlers.onUnlink));
  });

  chat.onSlashCommand('/status', async (event) => {
    await event.channel.post(await reply(event.raw, handlers.onStatus));
  });

  if (mode === 'webhook' && config.webhookUrl) {
    await setWebhook(config.botToken, config.webhookUrl, config.webhookSecret);
  }
  await chat.initialize();

  return {
    mode,
    handleWebhook: (request) => chat.webhooks.telegram(request),
    async stop() {
      inboundAdapter = null;
      await adapter.stopPolling().catch(() => undefined);
      await chat.shutdown();
    },
  };
}

async function setWebhook(
  botToken: string,
  url: string,
  secret: string | null,
): Promise<void> {
  const res = await fetch(
    `https://api.telegram.org/bot${botToken}/setWebhook`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url,
        allowed_updates: ['message'],
        drop_pending_updates: false,
        ...(secret ? { secret_token: secret } : {}),
      }),
    },
  );
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    description?: string;
  } | null;
  if (!body?.ok) {
    throw new Error(
      `setWebhook failed: ${body?.description ?? `HTTP ${res.status}`}`,
    );
  }
}
