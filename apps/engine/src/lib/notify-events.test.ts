import { describe, expect, mock, test } from 'bun:test';

const captured: {
  userId: string;
  render: (lang: 'zh' | 'en') => { title: string; body?: string };
}[] = [];
let capturing = false;

const real = await import('@hoko/notifications');
mock.module('@hoko/notifications', () => ({
  ...real,
  emitNotification: async (db: unknown, event: (typeof captured)[number]) => {
    if (!capturing) {
      return (
        real.emitNotification as unknown as (
          d: unknown,
          e: unknown,
        ) => Promise<boolean>
      )(db, event);
    }
    captured.push(event);
    return true;
  },
}));

const {
  notifyConditionalExecuted,
  notifyConditionalExpired,
  notifyConditionalFailed,
} = await import('./notify-events');

const account = { exchange: 'okx' as const, simulated: true };

async function titleOf(emit: () => Promise<void>): Promise<string> {
  captured.length = 0;
  capturing = true;
  try {
    await emit();
  } finally {
    capturing = false;
  }
  expect(captured.length).toBe(1);
  return captured[0]?.render('zh').title ?? '';
}

async function bodyOf(emit: () => Promise<void>): Promise<string> {
  captured.length = 0;
  capturing = true;
  try {
    await emit();
  } finally {
    capturing = false;
  }
  expect(captured.length).toBe(1);
  return captured[0]?.render('zh').body ?? '';
}

describe('notify-events close PnL', () => {
  const closed = {
    userId: 'u1',
    conditionalId: 'c-pnl',
    revision: 1,
    localOrderId: 'o-pnl',
    symbol: 'ETH-USDT-PERP',
    marketType: 'perp' as const,
    account,
    filledBase: '2',
    positionSide: 'long' as const,
    entryPrice: '3000',
  };

  test('TP closes a long: a gain carries +', async () => {
    const body = await bodyOf(() =>
      notifyConditionalExecuted({
        ...closed,
        kind: 'tp',
        avgFillPrice: '3100',
      }),
    );
    expect(body).toContain(
      '本笔盈亏 +200.0000 USDT（价格 +3.33%，未计手续费）',
    );
  });

  test('SL closes a long: a loss carries −', async () => {
    const body = await bodyOf(() =>
      notifyConditionalExecuted({
        ...closed,
        conditionalId: 'c-pnl-2',
        kind: 'sl',
        avgFillPrice: '2900',
      }),
    );
    expect(body).toContain('本笔盈亏 -200.0000 USDT');
  });

  test('with leverage: writes both the price change and ROE', async () => {
    const body = await bodyOf(() =>
      notifyConditionalExecuted({
        ...closed,
        conditionalId: 'c-pnl-lev',
        kind: 'sl',
        avgFillPrice: '2970',
        leverage: 10,
      }),
    );
    expect(body).toContain(
      '本笔盈亏 -60.0000 USDT（价格 -1.00%，收益率 -10.00%，未计手续费）',
    );
  });

  test('TP closes a short: the price prints its actual drop, ROE is positive', async () => {
    const body = await bodyOf(() =>
      notifyConditionalExecuted({
        ...closed,
        conditionalId: 'c-pnl-short',
        kind: 'tp',
        positionSide: 'short',
        avgFillPrice: '2970',
        leverage: 10,
      }),
    );
    expect(body).toContain(
      '本笔盈亏 +60.0000 USDT（价格 -1.00%，收益率 +10.00%，未计手续费）',
    );
  });

  test('limit leg accepted but unfilled: no fill price means no PnL', async () => {
    const body = await bodyOf(() =>
      notifyConditionalExecuted({
        ...closed,
        conditionalId: 'c-pnl-3',
        kind: 'tp',
        filledBase: undefined,
      }),
    );
    expect(body).not.toContain('盈亏');
  });

  test('a plan order opens a position; no PnL', async () => {
    const body = await bodyOf(() =>
      notifyConditionalExecuted({
        ...closed,
        conditionalId: 'c-pnl-4',
        kind: 'entry',
        avgFillPrice: '3100',
      }),
    );
    expect(body).not.toContain('盈亏');
  });

  test('coin-margined options cannot be converted to USD: no PnL', async () => {
    const body = await bodyOf(() =>
      notifyConditionalExecuted({
        ...closed,
        conditionalId: 'c-pnl-5',
        kind: 'tp',
        symbol: 'BTC-26DEC25-100000-C',
        marketType: 'option',
        entryPrice: '0.02',
        avgFillPrice: '0.03',
      }),
    );
    expect(body).not.toContain('盈亏');
  });
});

describe('notify-events KIND_LABEL', () => {
  test('execution notice: tp says take-profit, sl says stop-loss', async () => {
    const tp = await titleOf(() =>
      notifyConditionalExecuted({
        userId: 'u1',
        kind: 'tp',
        symbol: 'ETH-USDT-PERP',
        conditionalId: 'c1',
        revision: 1,
        localOrderId: 'o1',
        marketType: 'perp',
        account,
      }),
    );
    const sl = await titleOf(() =>
      notifyConditionalExecuted({
        userId: 'u1',
        kind: 'sl',
        symbol: 'ETH-USDT-PERP',
        conditionalId: 'c2',
        revision: 1,
        localOrderId: 'o2',
        marketType: 'perp',
        account,
      }),
    );
    expect(tp).toContain('止盈');
    expect(tp).not.toContain('止损');
    expect(sl).toContain('止损');
  });

  test('expiry notice: tp says take-profit', async () => {
    const tp = await titleOf(() =>
      notifyConditionalExpired({
        userId: 'u1',
        conditionalId: 'c3',
        kind: 'tp',
        symbol: 'ETH-USDT-PERP',
        marketType: 'perp',
        account,
      }),
    );
    expect(tp).toContain('止盈');
    expect(tp).not.toContain('止损');
  });

  test('failure notice: tp says take-profit', async () => {
    const tp = await titleOf(() =>
      notifyConditionalFailed({
        userId: 'u1',
        conditionalId: 'c4',
        revision: 1,
        keepMonitoring: false,
        kind: 'tp',
        symbol: 'ETH-USDT-PERP',
        reason: 'no_position',
        marketType: 'perp',
        account,
      }),
    );
    expect(tp).toContain('止盈');
    expect(tp).not.toContain('止损');
  });
});

describe('notify-events unverified fill qty: wording for in-progress and terminal states', () => {
  async function failure(
    reason: string,
    keepMonitoring: boolean,
    kind = 'timed_close',
  ) {
    captured.length = 0;
    capturing = true;
    try {
      await notifyConditionalFailed({
        userId: 'u1',
        conditionalId: `c-${reason}-${keepMonitoring}`,
        revision: 1,
        keepMonitoring,
        kind,
        symbol: 'BTC-USD-261225-200000-C',
        reason,
        marketType: 'option',
        account,
      });
    } finally {
      capturing = false;
    }
    expect(captured.length).toBe(1);
    return {
      zh: captured[0]?.render('zh').body ?? '',
      en: captured[0]?.render('en').body ?? '',
    };
  }

  test.each([
    ['source_fill_unverified', 'timed_close'],
    ['source_gone_unverified', 'timed_close'],
    ['ioc_fill_unverified', 'timed_close'],
    ['ioc_fill_unverified', 'entry'],
  ])(
    '%s (%s) retries exhausted: says it gave up and asks for a manual check, no longer says it is waiting to re-check',
    async (reason, kind) => {
      const { zh, en } = await failure(reason, false, kind);
      expect(zh).toContain('已放弃');
      expect(zh).toContain('请手动检查持仓');
      expect(zh).not.toContain('等待重查');
      expect(en).toContain('abandoned');
      expect(en).not.toMatch(/[一-鿿]/);
    },
  );

  test.each([true, false])(
    'source_gone_unverified (keepMonitoring=%p) does not say "canceled" and points out it may have filled',
    async (keepMonitoring) => {
      const { zh, en } = await failure(
        'source_gone_unverified',
        keepMonitoring,
      );
      expect(zh).not.toContain('已撤销');
      expect(zh).toContain('可能已');
      expect(zh).toContain('成交');
      expect(en).not.toMatch(/\bcanceled\b/);
      expect(en).toContain('may have');
      expect(en).not.toMatch(/[一-鿿]/);
    },
  );

  test('control: the canceled_unverified code still says "canceled" (we canceled it, so that is true)', async () => {
    const { zh } = await failure('source_fill_unverified', false);
    expect(zh).toContain('已撤销');
  });

  test('control: a tp/sl leg returning to monitoring (keepMonitoring) still says it is waiting to re-check', async () => {
    const { zh } = await failure('ioc_fill_unverified', true, 'sl');
    expect(zh).toContain('等待重查');
    expect(zh).not.toContain('已放弃');
  });
});
