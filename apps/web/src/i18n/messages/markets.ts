import type { Messages } from './types';

export const markets = {
  'markets-nav': { zh: '行情', en: 'Markets' },
  'markets-exchange': { zh: '交易所', en: 'Exchange' },
  'markets-key-fullscreen': { zh: '切换全屏', en: 'Toggle full screen' },
  'markets-axis-plus': {
    zh: '在此价画线或添加提醒',
    en: 'Draw a line or add an alert at this price',
  },
  'markets-alert-venue-unsupported': {
    zh: '这个交易所的行情暂不支持价格提醒',
    en: 'Price alerts aren’t available for this exchange’s charts yet',
  },
  'markets-wide-screen-only': {
    zh: '多图行情暂只支持大屏，请在电脑或横屏平板上打开（宽度至少 1024 像素）。',
    en: 'The multi-chart view needs a large screen for now. Open it on a computer or a landscape tablet (at least 1024 px wide).',
  },
  'markets-active-window-hint': {
    zh: '交易所、合约与周期作用于当前选中的窗口（点一下窗口即可选中）',
    en: 'Exchange, contract and interval apply to the selected window (click a window to select it)',
  },
  'markets-trade': { zh: '去交易', en: 'Trade' },
  'markets-trade-symbol': {
    zh: '去合约页交易 {symbol}',
    en: 'Trade {symbol} on Perps',
  },
  'markets-trade-hint': {
    zh: '在合约页打开 {exchange} {symbol}（选中窗口的合约）',
    en: 'Open {exchange} {symbol} on the Perps page (the selected window)',
  },
  'markets-save-rejected': {
    zh: '布局没能保存到账户（内容过大或存档已满），本机仍保留一份',
    en: "Couldn't save the layout to your account (too large or storage full); this device keeps a copy",
  },
  'markets-venue-list-failed': {
    zh: '合约列表加载失败，请检查网络后重试',
    en: "Couldn't load the contract list; check your connection and try again",
  },
  'markets-venue-no-match': {
    zh: '没有匹配的合约',
    en: 'No matching contracts',
  },
  'markets-load-failed': {
    zh: '{symbol} 的 K 线加载失败，稍后会自动重试',
    en: 'Candles for {symbol} failed to load; retrying shortly',
  },
} as const satisfies Messages;
