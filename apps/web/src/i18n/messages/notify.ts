import type { Messages } from './types';

export const notify = {
  'notify-failed-load-notifications': {
    zh: '加载通知失败',
    en: 'Failed to load notifications',
  },
  'notify-failed-load-unread-count': {
    zh: '加载未读数失败',
    en: 'Failed to load the unread count',
  },
  'notify-failed-mark-read': {
    zh: '标记已读失败',
    en: 'Failed to mark as read',
  },
  'notify-failed-load-telegram-connection-status': {
    zh: '加载 Telegram 绑定状态失败',
    en: 'Failed to load Telegram connection status',
  },
  'notify-server-has-no-telegram-bot-configured': {
    zh: '服务端尚未配置 Telegram Bot',
    en: 'The server has no Telegram bot configured yet',
  },
  'notify-failed-get-link-please-try-again': {
    zh: '获取绑定链接失败，请稍后重试',
    en: 'Failed to get the link, please try again shortly',
  },
  'notify-update-failed-please-try-again-shortly': {
    zh: '更新失败，请稍后重试',
    en: 'Update failed, please try again shortly',
  },
  'notify-failed-unlink-please-try-again-shortly': {
    zh: '解除绑定失败，请稍后重试',
    en: 'Failed to unlink, please try again shortly',
  },
  'notify-too-many-attempts-try-again-minute': {
    zh: '点得太快了，过一分钟再试',
    en: 'Too many attempts — try again in a minute',
  },
  'notify-send-failed-please-try-again-shortly': {
    zh: '发送失败，请稍后重试',
    en: 'Send failed, please try again shortly',
  },

  'notify-fill-reports': { zh: '成交回报', en: 'Fill reports' },
  'notify-tp-sl-triggered': { zh: '止盈止损触发', en: 'TP/SL triggered' },
  'notify-expiry-alerts-option-expiry-order-lifetime': {
    zh: '到期提醒（期权到期 / 订单有效期）',
    en: 'Expiry alerts (option expiry / order lifetime)',
  },
  'notify-liquidation-warnings-margin-buffer-over-50': {
    zh: '爆仓价预警（Hoko 下单开的仓位，保证金缓冲消耗 >50%）',
    en: 'Liquidation warnings (positions opened via Hoko, margin buffer over 50% used)',
  },
  'notify-account-problems-api-key-invalid-ip': {
    zh: '账户异常（API Key 失效 / IP 未加白）',
    en: 'Account problems (API key invalid / IP not allowlisted)',
  },
  'notify-price-alerts': { zh: '价格提醒', en: 'Price alerts' },
} as const satisfies Messages;
