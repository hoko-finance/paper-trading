import { describe, expect, test } from 'bun:test';
import journal from '../packages/db/drizzle/meta/_journal.json';

interface Snapshot {
  tables: Record<
    string,
    {
      columns: Record<string, unknown>;
      indexes: Record<
        string,
        { isUnique: boolean; where?: string; columns: { expression: string }[] }
      >;
      checkConstraints?: Record<string, { value: string }>;
    }
  >;
}

const last = journal.entries[journal.entries.length - 1];
const snapshot: Snapshot = await import(
  `../packages/db/drizzle/meta/${String(last?.idx).padStart(4, '0')}_snapshot.json`
).then((m) => m.default ?? m);

const orders = snapshot.tables['hoko.orders'];
const conditionals = snapshot.tables['hoko.conditional_orders'];

describe('migration contract: orders', () => {
  test.each([
    'time_in_force',
    'order_intent',
    'request_digest',
    'conditional_order_id',
    'tpsl',
    'margin_mode',
    'leverage',
  ])('column %s exists', (col) => {
    expect(Object.keys(orders?.columns ?? {})).toContain(col);
  });

  test('conditional_order_id partial index (join key of six criteria)', () => {
    const idx = orders?.indexes.orders_conditional_order_idx;
    expect(idx).toBeDefined();
    expect(idx?.where).toContain('conditional_order_id');
  });

  test('template_id partial index (propagation inflight scan)', () => {
    expect(orders?.indexes.orders_template_idx).toBeDefined();
  });

  test('(exchange_account_id, market_type, status) composite index', () => {
    const idx = orders?.indexes.orders_account_market_status_idx;
    expect(idx?.columns.map((c) => c.expression)).toEqual([
      'exchange_account_id',
      'market_type',
      'status',
    ]);
  });

  test('CHECK constraint exists with the correct value set', () => {
    const checks = orders?.checkConstraints ?? {};
    expect(checks.orders_time_in_force_chk?.value).toContain('postOnly');
    expect(checks.orders_order_intent_chk?.value).toContain('market');
    expect(checks.orders_margin_mode_chk?.value).toContain('isolated');
    expect(checks.orders_leverage_chk?.value).toContain('> 0');
  });
});

describe('migration contract: template_propagations (P5 propagation run/item)', () => {
  const runs = snapshot.tables['hoko.template_propagations'];
  const items = snapshot.tables['hoko.template_propagation_items'];

  test.each([
    'target_rules',
    'lease_owner',
    'lease_token',
    'lease_expires_at',
    'epoch',
    'attempt',
  ])('run column %s exists', (col) => {
    expect(Object.keys(runs?.columns ?? {})).toContain(col);
  });

  test.each(['frozen_mode', 'from_rules', 'source_spec_hash', 'skipped_legs'])(
    'item column %s exists',
    (col) => {
      expect(Object.keys(items?.columns ?? {})).toContain(col);
    },
  );

  test('only one unfinished run per template: WHERE must include pending/running/partial', () => {
    const idx = runs?.indexes.template_propagations_active_uq;
    expect(idx?.isUnique).toBe(true);
    for (const s of ['pending', 'running', 'partial']) {
      expect(idx?.where).toContain(`'${s}'`);
    }
  });

  test('list dedupe: UNIQUE(run_id, local_order_id)', () => {
    const idx = items?.indexes.template_propagation_items_run_order_uq;
    expect(idx?.isUnique).toBe(true);
    expect(idx?.columns.map((c) => c.expression)).toEqual([
      'run_id',
      'local_order_id',
    ]);
  });
});

describe('migration contract: conditional_orders', () => {
  test.each([
    'client_ref',
    'request_digest',
    'revision',
    'amended_at',
    'spec_history',
    'plan_request_id',
  ])('column %s exists', (col) => {
    expect(Object.keys(conditionals?.columns ?? {})).toContain(col);
  });

  test('UNIQUE(client_ref) WHERE NOT NULL (plan order idempotency)', () => {
    const idx = conditionals?.indexes.conditional_orders_client_ref_uq;
    expect(idx?.isUnique).toBe(true);
    expect(idx?.where).toContain('client_ref');
  });

  test("UNIQUE(group_id, kind) must have WHERE kind IN ('entry','timed_close')", () => {
    const idx = conditionals?.indexes.conditional_orders_group_kind_uq;
    expect(idx?.isUnique).toBe(true);
    expect(idx?.columns.map((c) => c.expression)).toEqual(['group_id', 'kind']);
    expect(idx?.where).toBeDefined();
    expect(idx?.where).toContain("'entry'");
    expect(idx?.where).toContain("'timed_close'");
  });

  test('plan_request_id partial index (reverse lookup key for plan order platform legs)', () => {
    const idx = conditionals?.indexes.conditional_orders_plan_request_idx;
    expect(idx).toBeDefined();
    expect(idx?.isUnique).toBe(false);
    expect(idx?.columns.map((c) => c.expression)).toEqual(['plan_request_id']);
    expect(idx?.where).toContain('plan_request_id');
  });
});

describe('migration contract: tpsl_templates', () => {
  const templates = snapshot.tables['hoko.tpsl_templates'];

  test('default strategy partial unique index: UNIQUE(user_id, scope) WHERE is_default', () => {
    const idx = templates?.indexes.tpsl_templates_user_default_uq;
    expect(idx?.isUnique).toBe(true);
    expect(idx?.columns.map((c) => c.expression)).toEqual(['user_id', 'scope']);
    expect(idx?.where).toContain('is_default');
    expect(idx?.where).toContain('deleted_at');
  });

  test('per-user row index: (user_id, adhoc, created_at) WHERE deleted_at IS NULL', () => {
    const idx = templates?.indexes.tpsl_templates_user_adhoc_created_idx;
    expect(idx?.isUnique).toBe(false);
    expect(idx?.columns.map((c) => c.expression)).toEqual([
      'user_id',
      'adhoc',
      'created_at',
    ]);
    expect(idx?.where).toContain('deleted_at');
  });
});

describe('migration contract: fills include fills from other clients', () => {
  const fills = snapshot.tables['hoko.fills'];

  test('order_id is nullable', () => {
    expect(
      (fills?.columns.order_id as { notNull?: boolean } | undefined)?.notNull,
    ).toBe(false);
  });

  test.each(['source', 'reduce_only'])('column %s exists', (col) => {
    expect(Object.keys(fills?.columns ?? {})).toContain(col);
  });

  test('ledger projection watermark scan index (account, ts, id)', () => {
    const idx = fills?.indexes.fills_account_ts_idx;
    expect(idx).toBeDefined();
    expect(idx?.columns.map((c) => c.expression)).toEqual([
      'exchange_account_id',
      'ts',
      'id',
    ]);
  });
});

describe('migration contract: lot ledger', () => {
  const lots = snapshot.tables['hoko.position_lots'];
  const closes = snapshot.tables['hoko.position_lot_closes'];
  const accounts = snapshot.tables['hoko.exchange_accounts'];

  test.each([
    'source',
    'open_qty',
    'remaining_qty',
    'entry_price',
    'entry_fee',
    'open_fill_id',
    'order_id',
    'template_id',
    'margin_mode',
    'opened_at',
    'closed_at',
  ])('position_lots column %s exists', (col) => {
    expect(Object.keys(lots?.columns ?? {})).toContain(col);
  });

  test('position_lots unique constraint includes open_fill_id', () => {
    const idx = lots?.indexes.position_lots_open_fill_uq;
    expect(idx?.isUnique).toBe(true);
    expect(idx?.columns.map((c) => c.expression)).toContain('open_fill_id');
  });

  test('position_lots FIFO scan is a partial index (remaining_qty > 0)', () => {
    const idx = lots?.indexes.position_lots_open_scan_idx;
    expect(idx).toBeDefined();
    expect(idx?.where).toContain('remaining_qty');
  });

  test('position_lot_closes unique constraint is (lot_id, close_fill_id)', () => {
    const idx = closes?.indexes.position_lot_closes_lot_fill_uq;
    expect(idx?.isUnique).toBe(true);
    expect(idx?.columns.map((c) => c.expression)).toEqual([
      'lot_id',
      'close_fill_id',
    ]);
  });

  test('position_lot_closes group key column is NOT NULL with a (user_id, close_group_key) index', () => {
    expect(
      (closes?.columns.close_group_key as { notNull?: boolean } | undefined)
        ?.notNull,
    ).toBe(true);
    const idx = closes?.indexes.position_lot_closes_user_group_idx;
    expect(idx?.columns.map((c) => c.expression)).toEqual([
      'user_id',
      'close_group_key',
    ]);
  });

  test('position_lot_closes cursor pagination index (user_id, closed_at desc, id desc)', () => {
    const idx = closes?.indexes.position_lot_closes_user_closed_idx;
    expect(idx).toBeDefined();
    expect(idx?.columns.map((c) => c.expression)).toEqual([
      'user_id',
      'closed_at',
      'id',
    ]);
  });

  test('pnl_basis column exists (unknown rows never enter stats)', () => {
    expect(Object.keys(closes?.columns ?? {})).toContain('pnl_basis');
  });

  test.each([
    'lots_cursor_ts',
    'lots_cursor_fill_id',
    'options_fills_cursor_at',
  ])('exchange_accounts column %s exists', (col) => {
    expect(Object.keys(accounts?.columns ?? {})).toContain(col);
  });
});

describe('migration contract: equity_snapshots', () => {
  const eq = snapshot.tables['hoko.equity_snapshots'];

  test.each(['day', 'equity_usd', 'net_deposit_usd', 'incomplete_accounts'])(
    'column %s exists',
    (col) => {
      expect(Object.keys(eq?.columns ?? {})).toContain(col);
    },
  );

  test('UNIQUE(user_id, day)', () => {
    const idx = eq?.indexes.equity_snapshots_user_day_uq;
    expect(idx?.isUnique).toBe(true);
    expect(idx?.columns.map((c) => c.expression)).toEqual(['user_id', 'day']);
  });

  test('net_deposit_usd is nullable', () => {
    expect(
      (eq?.columns.net_deposit_usd as { notNull?: boolean } | undefined)
        ?.notNull,
    ).toBe(false);
  });
});

describe('migration contract: OCO groups of perp plan orders', () => {
  const ledger = snapshot.tables['hoko.perp_plan_order_requests'];

  test('column oco_group_id exists', () => {
    expect(Object.keys(ledger?.columns ?? {})).toContain('oco_group_id');
  });

  test('reap scan key (account, oco_group_id), as a partial index', () => {
    const idx = ledger?.indexes.perp_plan_order_requests_oco_idx;
    expect(idx).toBeDefined();
    expect(idx?.columns.map((c) => c.expression)).toEqual([
      'exchange_account_id',
      'oco_group_id',
    ]);
    expect(idx?.where).toContain('oco_group_id');
  });
});

describe('migration contract: users', () => {
  const users = snapshot.tables['hoko.users'];
  test('lang column exists (the server picks push copy language by it)', () => {
    expect(users?.columns).toHaveProperty('lang');
  });
});

describe('migration contract: perp_tpsl_amendments', () => {
  const amendments = snapshot.tables['hoko.perp_tpsl_amendments'];
  test('target CHECK accepts plan_attached (amend audit of plan order attached legs)', () => {
    const v =
      amendments?.checkConstraints?.perp_tpsl_amendments_target_chk?.value;
    expect(v).toContain("'plan_attached'");
    expect(v).toContain("'position_leg'");
    expect(v).toContain("'order_attached'");
  });
});
