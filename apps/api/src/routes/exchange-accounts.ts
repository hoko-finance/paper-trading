import { schema } from '@hoko/db';
import {
  AuthError,
  type ExchangeCredentials,
  getAdapter,
  type Logger,
  NetworkError,
  PermissionError,
  type PrivateTradingClient,
  RateLimitError,
  UnsupportedError,
} from '@hoko/exchange-adapters';
import { endAccountPositionRounds } from '@hoko/notifications';
import {
  type AccountEquity,
  type ApiKeyCheckResult,
  accountLimitInfo,
  accountLimits,
  apiKeyCheckResult,
  type BindExchangeAccountRequest,
  bindExchangeAccountRequest,
  type EquityErrorCode,
  type ExchangeAccount,
  type ExchangeId,
  exchangeAccount,
  hasBlockedPermissions,
  isIpRejection,
  MULTI_ACCOUNTS_PER_EXCHANGE,
  missingEgressIps,
  portfolioSummary,
  positionsSummary,
  reasonDetail,
  updateExchangeAccountRequest,
} from '@hoko/schemas';
import {
  forgetSecret,
  registerSecretsIn,
  scrubMeta,
  scrubTokens,
} from '@hoko/telemetry';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  bindRefusal,
  bindRefusalLocked,
  boundAccountValues,
  collectUserSignals,
  enrichBindCheck,
  enrichRefreshedCheck,
  onAccountBoundLocked,
  refreshedAccountValues,
} from '../cloud-hooks';
import { countBoundAccounts, lockUserBinding } from '../lib/account-bind-guard';
import { noteSyncFailure, noteSyncSuccess } from '../lib/account-fault-hooks';
import { writeBoundAccount } from '../lib/account-row-write';
import { authFailureCode } from '../lib/auth-failure';
import { decryptCredentials } from '../lib/crypto';
import { db } from '../lib/db';
import { configuredEgressIps, getEgressIps } from '../lib/egress';
import { env } from '../lib/env';
import { resetPositionHistorySync } from '../lib/exchange-position-history';
import { syncOptionActivity } from '../lib/option-activity';
import { OPEN_STATUSES } from '../lib/option-order';
import { syncPerpActivity } from '../lib/perp-activity';
import {
  listLocalPositions,
  syncAllIfStale,
  toAccountPositions,
} from '../lib/portfolio-positions';
import { accountLimitHit, planAddsRow, planRebind } from '../lib/rebind-plan';
import { canBindSimulated } from '../lib/simulated-access';
import {
  cachedTransfers,
  computeTodayPnl,
  loadTodayBaseline,
  type TransfersOutcome,
  transfersNetUsd,
} from '../lib/today-pnl';
import { inAccountContext } from '../lib/user-identity';
import { ensureUser } from '../lib/users';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

const {
  exchangeAccounts,
  orders,
  fills,
  optionPositions,
  optionSettlements,
  fundingPayments,
  exchangePositionHistory,
  conditionalOrders,
  perpPositions,
  perpPlanOrders,
  perpPlanOrderRequests,
  perpTpslAmendments,
  perpTpslLegSightings,
  positionLots,
  positionLotCloses,
} = schema;

const errorBody = z.object({
  error: z.enum([
    'passphrase_required',
    'exchange_not_supported',
    'invalid_credentials',
    'withdraw_permission',
    'ip_whitelist_incomplete',
    'classic_account_unsupported',
    'exchange_unavailable',
    'pending_activity',
    'clear_confirm_required',
    'live_to_sim_forbidden',
    'master_key_required',
    'simulated_not_allowed',
    'master_account_taken',
    'account_limit',
    'account_id_unavailable',
    'read_permission_required',
    'concurrent_bind',
    'not_found',
  ]),
  check: apiKeyCheckResult.optional(),
  limit: accountLimitInfo.optional(),
});

const internalErrorResponse = {
  description: '服务端内部错误（如账户凭证解密失败），定位信息见服务端日志',
  content: {
    'application/json': {
      schema: z.object({ error: z.literal('internal_error') }),
    },
  },
};

const listRoute = createRoute({
  method: 'get',
  path: '/',
  responses: {
    200: {
      description: '已绑定的交易所账户（资产、仓位、连接状态入口）',
      content: { 'application/json': { schema: z.array(exchangeAccount) } },
    },
  },
});

const portfolioRoute = createRoute({
  method: 'get',
  path: '/portfolio',
  responses: {
    200: {
      description:
        '已绑定账户的资产汇总（逐账户拉交易所权益，失败的账户 equityUsd 缺省）',
      content: { 'application/json': { schema: portfolioSummary } },
    },
    500: internalErrorResponse,
  },
});

const positionsRoute = createRoute({
  method: 'get',
  path: '/positions',
  responses: {
    200: {
      description:
        '已绑定账户的持仓汇总（逐账户拉交易所在仓合约，失败的账户 positions 为空并带 error）',
      content: { 'application/json': { schema: positionsSummary } },
    },
    500: internalErrorResponse,
  },
});

const capabilitiesRoute = createRoute({
  method: 'get',
  path: '/capabilities',
  responses: {
    200: {
      description:
        '当前用户的绑定能力：模拟盘是否开放；绑定条数上限（环境变量可调，#832）',
      content: {
        'application/json': {
          schema: z.object({ simulated: z.boolean(), limits: accountLimits }),
        },
      },
    },
  },
});

const checkRoute = createRoute({
  method: 'post',
  path: '/check',
  request: {
    body: {
      content: { 'application/json': { schema: bindExchangeAccountRequest } },
    },
  },
  responses: {
    200: {
      description: '凭证权限检测结果（不落库；绑定向导失焦自动检测用）',
      content: { 'application/json': { schema: apiKeyCheckResult } },
    },
    403: {
      description: '模拟盘未对该账号开放（simulated_not_allowed）',
      content: { 'application/json': { schema: errorBody } },
    },
    422: {
      description: '请求不完整（如 OKX/Bitget 缺 passphrase）',
      content: { 'application/json': { schema: errorBody } },
    },
    501: {
      description: '该交易所私有接口尚未接入',
      content: { 'application/json': { schema: errorBody } },
    },
    502: {
      description: '交易所不可达',
      content: { 'application/json': { schema: errorBody } },
    },
  },
});

const bindRoute = createRoute({
  method: 'post',
  path: '/',
  request: {
    body: {
      content: { 'application/json': { schema: bindExchangeAccountRequest } },
    },
  },
  responses: {
    200: {
      description: '绑定成功，返回权限检测结果',
      content: { 'application/json': { schema: exchangeAccount } },
    },
    409: {
      description:
        '重绑冲突：换绑其他账户但旧账户仍有在途委托/持仓（pending_activity），' +
        '模拟盘 → 实盘切换未带用户确认（clear_confirm_required），' +
        '已绑实盘的交易所试图改绑模拟盘（live_to_sim_forbidden，须先解绑），' +
        '或母账户当前被其他用户绑着（master_account_taken，#820），' +
        '或绑定条数已达上限（account_limit，limit 说明是每交易所还是合计，#831），' +
        '或同一用户并发绑定撞车（concurrent_bind，单 Key 模式下，重试即可）',
      content: { 'application/json': { schema: errorBody } },
    },
    403: {
      description:
        '模拟盘未对该账号开放（simulated_not_allowed）：模拟盘仅供内部账号联调，' +
        '对外只开放实盘 Key 绑定',
      content: { 'application/json': { schema: errorBody } },
    },
    422: {
      description:
        '权限检测未通过（Key 无效，或具备提现权限 → block 绑定，PRD P0），' +
        '或 Key 已配 IP 白名单却漏了我方出口 IP（ip_whitelist_incomplete），' +
        '或实盘凭证在无主密钥环境被拒绝落库（master_key_required，审计 M-4），' +
        '或交易所没回账户 uid（account_id_unavailable：账户按 uid 去重，取不到无法判定是不是同一个账户，#831；' +
        'Key 没有读取权限时取不到 uid，回 read_permission_required）',
      content: { 'application/json': { schema: errorBody } },
    },
    501: {
      description: '该交易所私有接口尚未接入',
      content: { 'application/json': { schema: errorBody } },
    },
    502: {
      description:
        '交易所不可达（含审计 L8：重绑守卫因限流/网络/超时判不出旧账户有无在途数据，' +
        '按不可判定拒绝换绑，稍后重试）',
      content: { 'application/json': { schema: errorBody } },
    },
  },
});

const updateRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        'application/json': { schema: updateExchangeAccountRequest },
      },
    },
  },
  responses: {
    200: {
      description: '已更新，返回更新后的账户',
      content: { 'application/json': { schema: exchangeAccount } },
    },
    404: {
      description: '账户不存在、不属于当前用户，或已解绑',
      content: { 'application/json': { schema: errorBody } },
    },
  },
});

const unbindRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: '一键解绑：立即销毁密文（应急机制），保留行用于审计',
      content: {
        'application/json': { schema: z.object({ ok: z.boolean() }) },
      },
    },
    404: {
      description: '账户不存在或不属于当前用户',
      content: { 'application/json': { schema: errorBody } },
    },
  },
});

const pendingActivityRoute = createRoute({
  method: 'get',
  path: '/{id}/pending-activity',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description:
        '该账户在交易所侧的在途数据（未成交委托数 / 持仓数），供解绑确认弹窗点名',
      content: {
        'application/json': {
          schema: z.object({
            openOrders: z.number().int(),
            positions: z.number().int(),
          }),
        },
      },
    },
    404: {
      description: '账户不存在、不属于当前用户，或已解绑（无凭证可查）',
      content: { 'application/json': { schema: errorBody } },
    },
    502: {
      description:
        '判不出在途数据（限流/网络/超时/Key 失效/该交易所暂不支持读取委托）',
      content: { 'application/json': { schema: errorBody } },
    },
  },
});

function toCredentials(
  req: BindExchangeAccountRequest,
): ExchangeCredentials | null {
  switch (req.exchange) {
    case 'okx':
    case 'bitget':
      if (!req.passphrase) return null;
      return {
        exchange: req.exchange,
        apiKey: req.apiKey,
        apiSecret: req.apiSecret,
        passphrase: req.passphrase,
        simulated: req.simulated ?? false,
      };
    case 'binance':
    case 'bybit':
    case 'deribit':
      return {
        exchange: req.exchange,
        apiKey: req.apiKey,
        apiSecret: req.apiSecret,
        simulated: req.simulated ?? false,
      };
    default:
      return null;
  }
}

async function withEgressHint(
  exchange: ExchangeId,
  check: ApiKeyCheckResult,
): Promise<ApiKeyCheckResult> {
  if (
    check.valid ||
    !check.reason ||
    !isIpRejection(exchange, check.reason.code, check.reason.detail)
  ) {
    return check;
  }
  const egressIps = await getEgressIps().catch(() => []);
  return {
    ...check,
    reason: {
      ...check.reason,
      ipRejected: true,
      ...(egressIps.length ? { egressIps } : {}),
    },
  };
}

function logVerifyFailure(
  exchange: ExchangeId,
  credentials: ExchangeCredentials,
  err: unknown,
): void {
  const secrets =
    'apiKey' in credentials
      ? [
          credentials.apiKey,
          credentials.apiSecret,
          'passphrase' in credentials ? credentials.passphrase : '',
        ]
      : [credentials.walletAddress, credentials.privateKey];
  let text = reasonText(err);
  for (const secret of secrets)
    if (secret) text = text.replaceAll(secret, '***');
  console.warn(
    `[bind] verify failed exchange=${exchange} error=${err instanceof Error ? err.name : typeof err}: ${scrubTokens(text)}`,
  );
}

const fmtMeta = (meta: unknown): string =>
  meta ? JSON.stringify(scrubMeta(meta)) : '';
const bindLogger: Logger = {
  debug: () => {},
  info: (msg, meta) => console.log(`[bind] ${msg} ${fmtMeta(meta)}`),
  warn: (msg, meta) => console.warn(`[bind] ${msg} ${fmtMeta(meta)}`),
  error: (msg, meta) => console.error(`[bind] ${msg} ${fmtMeta(meta)}`),
};

type VerifyResult =
  | { ok: true; check: ApiKeyCheckResult }
  | {
      ok: false;
      status: 422 | 501 | 502;
      error: z.infer<typeof errorBody>['error'];
    };

export async function verify(
  req: BindExchangeAccountRequest,
): Promise<VerifyResult> {
  const credentials = toCredentials(req);
  if (!credentials) {
    return req.exchange === 'okx' || req.exchange === 'bitget'
      ? { ok: false, status: 422, error: 'passphrase_required' }
      : { ok: false, status: 501, error: 'exchange_not_supported' };
  }
  const scoped = registerSecretsIn(credentials);
  try {
    return await verifyWith(req, credentials);
  } finally {
    for (const v of scoped) forgetSecret(v);
  }
}

async function verifyWith(
  req: BindExchangeAccountRequest,
  credentials: ExchangeCredentials,
): Promise<VerifyResult> {
  let client: PrivateTradingClient;
  try {
    client = getAdapter(req.exchange).createPrivateClient(credentials, {
      logger: bindLogger,
    });
  } catch {
    return { ok: false, status: 501, error: 'exchange_not_supported' };
  }

  try {
    const check = await enrichBindCheck(req, await client.verifyCredentials());
    return { ok: true, check: await withEgressHint(req.exchange, check) };
  } catch (err) {
    if (err instanceof AuthError) {
      return {
        ok: true,
        check: await withEgressHint(req.exchange, {
          valid: false,
          reason: {
            code: err.raw?.code,
            message: err.raw?.message,
            detail: reasonDetail(err.raw?.reason),
          },
          permissions: { read: false, trade: false, withdraw: false },
          ipWhitelisted: 'unknown',
        }),
      };
    }
    if (err instanceof NetworkError || err instanceof RateLimitError) {
      logVerifyFailure(req.exchange, credentials, err);
      return { ok: false, status: 502, error: 'exchange_unavailable' };
    }
    if (err instanceof Error && err.message.startsWith('TODO')) {
      return { ok: false, status: 501, error: 'exchange_not_supported' };
    }
    logVerifyFailure(req.exchange, credentials, err);
    return { ok: false, status: 502, error: 'exchange_unavailable' };
  } finally {
    await client?.close().catch(() => {});
  }
}

class CredentialsUnreadableError extends Error {
  constructor(accountId: string, exchange: string, cause: unknown) {
    super(
      `credentials undecryptable account=${accountId} exchange=${exchange}: ${reasonText(cause)}`,
    );
    this.name = 'CredentialsUnreadableError';
  }
}

function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  controller?: AbortController,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller?.abort();
      reject(new Error(`timeout after ${ms}ms`));
    }, ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function classifyEquityError(reason: unknown): EquityErrorCode {
  if (reason instanceof AuthError) return authFailureCode(reason);
  if (reason instanceof Error && reason.message.startsWith('TODO'))
    return 'unsupported';
  return 'unavailable';
}

export function fetchAccountEquity(
  row: typeof exchangeAccounts.$inferSelect,
): Promise<AccountEquity> {
  return fetchAccountEquityDetail(row).then((d) => d.equity);
}

interface AccountEquityDetail {
  equity: AccountEquity;
  transfers?: TransfersOutcome;
}

function fetchAccountEquityDetail(
  row: typeof exchangeAccounts.$inferSelect,
  opts: {
    transfers?: { since: number; currencies?: readonly string[] };
  } = {},
): Promise<AccountEquityDetail> {
  return inAccountContext(row, () => fetchAccountEquityInner(row, opts));
}

async function fetchAccountEquityInner(
  row: typeof exchangeAccounts.$inferSelect,
  opts: { transfers?: { since: number; currencies?: readonly string[] } },
): Promise<AccountEquityDetail> {
  let check = row.lastCheck;
  let transfers: TransfersOutcome | undefined;
  let equityUsd: string | undefined;
  let coinBalances: AccountEquity['coinBalances'];
  let balances: AccountEquity['balances'];
  let equityError: EquityErrorCode | undefined;

  const result = (): AccountEquityDetail => ({
    equity: {
      accountId: row.id,
      exchange: row.exchange,
      simulated: row.simulated,
      apiKeyMasked: row.apiKeyMasked ?? undefined,
      ...(check ? { readOnly: !check.permissions.trade } : {}),
      ...(equityUsd !== undefined ? { equityUsd } : {}),
      ...(coinBalances ? { coinBalances } : {}),
      ...(balances ? { balances } : {}),
      ...(equityError ? { equityError } : {}),
    },
    ...(opts.transfers
      ? { transfers: transfers ?? { status: 'unknown', reason: 'failed' } }
      : {}),
  });

  let credentials: ExchangeCredentials;
  try {
    credentials = decryptCredentials<ExchangeCredentials>(row);
  } catch (err) {
    console.error(
      `[portfolio] credentials undecryptable account=${row.id} exchange=${row.exchange}: ${reasonText(err)}`,
    );
    throw new CredentialsUnreadableError(row.id, row.exchange, err);
  }

  const controller = new AbortController();
  let client: PrivateTradingClient | undefined;
  try {
    client = getAdapter(row.exchange).createPrivateClient(credentials, {
      signal: controller.signal,
    });
    const want = opts.transfers;
    const getTransfers = client.getAccountTransfers?.bind(client);
    const [balancesRes, checkRes, transfersRes] = await Promise.allSettled([
      withTimeout(client.getBalances(), 8_000, controller),
      withTimeout(client.verifyCredentials(), 8_000, controller),
      want && getTransfers
        ? withTimeout(
            cachedTransfers(row.id, want.since, () =>
              getTransfers({
                since: want.since,
                ...(want.currencies ? { currencies: want.currencies } : {}),
              }),
            ),
            8_000,
          )
        : Promise.resolve(undefined),
    ]);

    if (want) {
      if (!getTransfers) {
        transfers = { status: 'unknown', reason: 'unsupported' };
      } else if (
        transfersRes.status === 'fulfilled' &&
        transfersRes.value &&
        balancesRes.status === 'fulfilled'
      ) {
        transfers = transfersNetUsd(transfersRes.value, balancesRes.value);
      } else {
        transfers = { status: 'unknown', reason: 'failed' };
        if (transfersRes.status === 'rejected') {
          console.warn(
            `[portfolio] transfers fetch failed account=${row.id} exchange=${row.exchange}: ${reasonText(transfersRes.reason)}`,
          );
        }
      }
    }

    if (balancesRes.status === 'fulfilled') {
      const equity = balancesRes.value.reduce(
        (sum, b) => sum + Number(b.usdValue ?? 0),
        0,
      );
      equityUsd = equity.toFixed(2);
      coinBalances = balancesRes.value
        .filter((b) => Number(b.available) > 0)
        .map((b) => ({ currency: b.currency, available: b.available }));
      balances = balancesRes.value.filter((b) => Number(b.total) > 0);
      noteSyncSuccess(row);
    } else {
      noteSyncFailure(row.id, balancesRes.reason, false);
      equityError = classifyEquityError(balancesRes.reason);
      console.warn(
        `[portfolio] equity fetch failed account=${row.id} exchange=${row.exchange} reason=${equityError}: ${reasonText(balancesRes.reason)}`,
      );
    }

    if (checkRes.status === 'fulfilled' && checkRes.value.valid) {
      const fresh = enrichRefreshedCheck(
        row.exchange,
        checkRes.value,
        row.brokerAffiliation ?? row.lastCheck?.brokerAffiliation ?? null,
      );
      const affiliation =
        fresh.brokerAffiliation && fresh.brokerAffiliation !== 'unknown'
          ? fresh.brokerAffiliation
          : undefined;
      if (
        JSON.stringify(fresh) !== JSON.stringify(check) ||
        (affiliation !== undefined && affiliation !== row.brokerAffiliation)
      ) {
        await db
          .update(exchangeAccounts)
          .set({
            lastCheck: fresh,
            ipWhitelisted:
              fresh.ipWhitelisted === 'unknown' ? null : fresh.ipWhitelisted,
            ...(affiliation !== undefined
              ? { brokerAffiliation: affiliation }
              : {}),
            ...refreshedAccountValues(fresh),
          })
          .where(eq(exchangeAccounts.id, row.id));
        console.log(
          `[portfolio] permissions refreshed account=${row.id} exchange=${row.exchange} trade=${fresh.permissions.trade}`,
        );
      }
      check = fresh;
    }
  } catch (err) {
    equityError = classifyEquityError(err);
    console.warn(
      `[portfolio] equity fetch failed account=${row.id} exchange=${row.exchange} reason=${equityError}: ${reasonText(err)}`,
    );
  } finally {
    controller.abort();
    await client?.close().catch(() => {});
  }
  return result();
}

function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function maskApiKey(apiKey: string): string {
  return `${apiKey.slice(0, 5)}${'*'.repeat(5)}`;
}

function toApiShape(
  row: typeof exchangeAccounts.$inferSelect,
): ExchangeAccount {
  return {
    id: row.id,
    exchange: row.exchange,
    label: row.label ?? undefined,
    status: row.status,
    simulated: row.simulated,
    apiKeyMasked: row.apiKeyMasked ?? undefined,
    check: row.lastCheck ?? undefined,
    ...(row.authFaultCode && row.authFaultSince
      ? {
          authFault: {
            code: row.authFaultCode,
            since: row.authFaultSince.getTime(),
          },
        }
      : {}),
  };
}

async function findRebindTarget(
  conn: Pick<typeof db, 'query'>,
  userId: string,
  exchange: ExchangeId,
  accountRef: string,
  simulated: boolean,
): Promise<typeof exchangeAccounts.$inferSelect | undefined> {
  if (MULTI_ACCOUNTS_PER_EXCHANGE) {
    const sameAccount = and(
      eq(exchangeAccounts.userId, userId),
      eq(exchangeAccounts.exchange, exchange),
      eq(exchangeAccounts.exchangeAccountRef, accountRef),
      eq(exchangeAccounts.simulated, simulated),
    );
    return (
      (await conn.query.exchangeAccounts.findFirst({
        where: and(sameAccount, ne(exchangeAccounts.status, 'unbound')),
      })) ??
      conn.query.exchangeAccounts.findFirst({
        where: sameAccount,
        orderBy: (t, { desc }) => desc(t.createdAt),
      })
    );
  }
  const byExchange = and(
    eq(exchangeAccounts.userId, userId),
    eq(exchangeAccounts.exchange, exchange),
  );
  return (
    (await conn.query.exchangeAccounts.findFirst({
      where: and(byExchange, ne(exchangeAccounts.status, 'unbound')),
      orderBy: (t, { desc }) => desc(t.createdAt),
    })) ??
    conn.query.exchangeAccounts.findFirst({
      where: byExchange,
      orderBy: (t, { desc }) => desc(t.createdAt),
    })
  );
}

type PendingActivity =
  | { verdict: 'counted'; openOrders: number; positions: number }
  | { verdict: 'no' | 'unknown' };

const LOCAL_PENDING_CONDITIONAL_STATUSES = [
  'pending',
  'active',
  'triggered',
] as const;

async function countLocalPendingConditionalOrders(
  exchangeAccountId: string,
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(conditionalOrders)
    .where(
      and(
        eq(conditionalOrders.exchangeAccountId, exchangeAccountId),
        inArray(conditionalOrders.status, [
          ...LOCAL_PENDING_CONDITIONAL_STATUSES,
        ]),
      ),
    );
  return row?.n ?? 0;
}

async function countPendingActivity(
  row: typeof exchangeAccounts.$inferSelect,
): Promise<PendingActivity> {
  let credentials: ExchangeCredentials;
  try {
    credentials = decryptCredentials<ExchangeCredentials>(row);
  } catch (err) {
    console.warn(
      `[bind] pending-activity skipped (credentials unreadable) account=${row.id}: ${reasonText(err)}`,
    );
    return { verdict: 'no' };
  }
  const controller = new AbortController();
  let client: PrivateTradingClient | undefined;
  try {
    const c = getAdapter(row.exchange).createPrivateClient(credentials, {
      signal: controller.signal,
    });
    client = c;
    const [ordersRes, positionsRes, conditionalRes] = await Promise.all([
      withTimeout(c.getOpenOrders(), 8_000, controller),
      withTimeout(c.getPositions(), 8_000, controller),
      withTimeout(
        Promise.resolve().then(() => c.getOpenConditionalOrders()),
        8_000,
        controller,
      ).then(
        (rows) => ({ ok: true as const, count: rows.length }),
        (err: unknown) => ({ ok: false as const, err }),
      ),
    ]);
    let conditionalCount = 0;
    if (conditionalRes.ok) {
      conditionalCount = conditionalRes.count;
    } else {
      const verdict = classifyPendingActivityError(conditionalRes.err);
      console.warn(
        `[bind] pending-activity conditional orders ${verdict === 'no' ? 'skipped' : 'indecisive'} account=${row.id} exchange=${row.exchange}: ${reasonText(conditionalRes.err)}`,
      );
      if (verdict === 'unknown') return { verdict: 'unknown' };
    }
    const localConditionals = await countLocalPendingConditionalOrders(row.id);
    return {
      verdict: 'counted',
      openOrders: ordersRes.length + conditionalCount + localConditionals,
      positions: positionsRes.length,
    };
  } catch (err) {
    const verdict = classifyPendingActivityError(err);
    console.warn(
      `[bind] pending-activity ${verdict === 'no' ? 'skipped' : 'indecisive'} (fetch failed) account=${row.id} exchange=${row.exchange}: ${reasonText(err)}`,
    );
    return { verdict };
  } finally {
    controller.abort();
    await client?.close().catch(() => {});
  }
}

async function hasPendingActivity(
  row: typeof exchangeAccounts.$inferSelect,
): Promise<'yes' | 'no' | 'unknown'> {
  if ((await countLocalPendingConditionalOrders(row.id)) > 0) return 'yes';
  const activity = await countPendingActivity(row);
  if (activity.verdict !== 'counted') return activity.verdict;
  return activity.openOrders > 0 || activity.positions > 0 ? 'yes' : 'no';
}

function classifyPendingActivityError(err: unknown): 'no' | 'unknown' {
  if (err instanceof AuthError || err instanceof PermissionError) return 'no';
  if (err instanceof UnsupportedError) return 'no';
  if (err instanceof Error && err.message.startsWith('TODO')) return 'no';
  return 'unknown';
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function clearExchangeOrderData(
  tx: DbTx,
  exchangeAccountId: string,
): Promise<void> {
  await tx
    .select({ id: exchangeAccounts.id })
    .from(exchangeAccounts)
    .where(eq(exchangeAccounts.id, exchangeAccountId))
    .for('update');
  await tx
    .delete(conditionalOrders)
    .where(eq(conditionalOrders.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(positionLotCloses)
    .where(eq(positionLotCloses.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(positionLots)
    .where(eq(positionLots.exchangeAccountId, exchangeAccountId));
  await tx.delete(fills).where(eq(fills.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(orders)
    .where(eq(orders.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(optionPositions)
    .where(eq(optionPositions.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(perpPositions)
    .where(eq(perpPositions.exchangeAccountId, exchangeAccountId));
  await endAccountPositionRounds(tx, exchangeAccountId);
  await tx
    .delete(perpPlanOrders)
    .where(eq(perpPlanOrders.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(perpPlanOrderRequests)
    .where(eq(perpPlanOrderRequests.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(optionSettlements)
    .where(eq(optionSettlements.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(fundingPayments)
    .where(eq(fundingPayments.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(exchangePositionHistory)
    .where(eq(exchangePositionHistory.exchangeAccountId, exchangeAccountId));
  resetPositionHistorySync(exchangeAccountId);
  await tx
    .delete(perpTpslAmendments)
    .where(eq(perpTpslAmendments.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(perpTpslLegSightings)
    .where(eq(perpTpslLegSightings.exchangeAccountId, exchangeAccountId));
  await tx
    .update(exchangeAccounts)
    .set({
      perpsSyncedAt: null,
      perpsPositionsSyncedAt: null,
      optionsSyncedAt: null,
      perpsFillsCursorAt: null,
      optionsFillsCursorAt: null,
      lotsCursorTs: null,
      lotsCursorFillId: null,
      fundingCoveredFrom: null,
      fundingCoveredTo: null,
    })
    .where(eq(exchangeAccounts.id, exchangeAccountId));
}

const CUTOVER_RECONCILE_BUDGET_MS = 12_000;

const UNBIND_RECONCILE_BUDGET_MS = 4_000;

async function reconcileBeforeCredentialLoss(
  row: typeof exchangeAccounts.$inferSelect,
  budgetMs: number,
): Promise<void> {
  const started = Date.now();
  try {
    await withTimeout(
      Promise.allSettled([
        syncPerpActivity(row.userId, row.exchange, {
          force: true,
          accountId: row.id,
        }),
        syncOptionActivity(row.userId, row.exchange, {
          force: true,
          accountId: row.id,
        }),
      ]),
      budgetMs,
    );
    console.log(
      `[audit] exchange-account final reconcile done account=${row.id} ms=${Date.now() - started}`,
    );
  } catch (e) {
    console.warn(
      `[bind] final reconcile incomplete account=${row.id} ms=${Date.now() - started}: ${reasonText(e)}`,
    );
  }
}

async function dropAccountMirrors(
  tx: DbTx,
  exchangeAccountId: string,
): Promise<void> {
  await tx
    .delete(perpPositions)
    .where(eq(perpPositions.exchangeAccountId, exchangeAccountId));
  await endAccountPositionRounds(tx, exchangeAccountId);
  await tx
    .delete(perpPlanOrders)
    .where(eq(perpPlanOrders.exchangeAccountId, exchangeAccountId));
  await tx
    .delete(optionPositions)
    .where(eq(optionPositions.exchangeAccountId, exchangeAccountId));
  await tx
    .update(exchangeAccounts)
    .set({
      perpsSyncedAt: null,
      perpsPositionsSyncedAt: null,
      optionsSyncedAt: null,
    })
    .where(eq(exchangeAccounts.id, exchangeAccountId));
}

async function closeOutOpenOrders(
  tx: DbTx,
  exchangeAccountId: string,
): Promise<number> {
  const closed = await tx
    .update(orders)
    .set({
      status: 'canceled',
      rejectReason: 'account_rebound',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(orders.exchangeAccountId, exchangeAccountId),
        inArray(orders.status, [...OPEN_STATUSES]),
      ),
    )
    .returning({ id: orders.id });
  return closed.length;
}

const router = new OpenAPIHono<AuthEnv>();
router.use('*', requireAuth);
router.use(
  '*',
  rateLimit({
    windowMs: 60_000,
    max: 10,
    methods: ['POST', 'DELETE', 'PATCH'],
  }),
);
router.use(
  '/:id/pending-activity',
  rateLimit({ windowMs: 60_000, max: 20, methods: ['GET'] }),
);

export const exchangeAccountsRoutes = router
  .openapi(listRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const rows = await db.query.exchangeAccounts.findMany({
      where: and(
        eq(exchangeAccounts.userId, user.id),
        ne(exchangeAccounts.status, 'unbound'),
      ),
      orderBy: (t, { desc }) => desc(t.createdAt),
    });
    return c.json(rows.map(toApiShape), 200);
  })
  .openapi(portfolioRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const rows = await db.query.exchangeAccounts.findMany({
      where: and(
        eq(exchangeAccounts.userId, user.id),
        ne(exchangeAccounts.status, 'unbound'),
      ),
      orderBy: (t, { desc }) => desc(t.createdAt),
    });
    const baseline = await loadTodayBaseline(user.id);
    const baselineById = new Map(
      (baseline?.accounts ?? []).map((a) => [a.accountId, a]),
    );
    const details = await Promise.all(
      rows.map((row) => {
        const inBaseline =
          baseline !== undefined &&
          !row.simulated &&
          (!baseline.accounts || baselineById.has(row.id));
        const currencies = baselineById.get(row.id)?.currencies;
        return fetchAccountEquityDetail(
          row,
          inBaseline && baseline
            ? {
                transfers: {
                  since: baseline.capturedAt,
                  ...(currencies ? { currencies } : {}),
                },
              }
            : {},
        );
      }),
    ).catch((err) => {
      if (err instanceof CredentialsUnreadableError) return null;
      throw err;
    });
    if (!details) return c.json({ error: 'internal_error' as const }, 500);
    const accounts = details.map((d) => d.equity);
    const todayPnl = computeTodayPnl(
      baseline,
      details.map((d) => ({
        accountId: d.equity.accountId,
        simulated: d.equity.simulated,
        ...(d.equity.equityUsd !== undefined
          ? { equityUsd: Number(d.equity.equityUsd) }
          : {}),
        ...(d.transfers ? { transfers: d.transfers } : {}),
      })),
    );
    const totalUsd = accounts
      .reduce((sum, a) => sum + Number(a.equityUsd ?? 0), 0)
      .toFixed(2);
    const egressIps = accounts.some((a) => a.equityError === 'ip_rejected')
      ? await getEgressIps().catch(() => [])
      : [];
    return c.json(
      {
        totalUsd,
        accounts,
        todayPnl,
        ...(egressIps.length ? { egressIps } : {}),
      },
      200,
    );
  })
  .openapi(positionsRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const result = await listLocalPositions(user.id);
    syncAllIfStale(user.id);
    return c.json({ accounts: toAccountPositions(result) }, 200);
  })
  .openapi(capabilitiesRoute, async (c) => {
    return c.json(
      {
        simulated: await canBindSimulated(c.get('privyDid')),
        limits: {
          perExchange: env.MAX_ACCOUNTS_PER_EXCHANGE,
          perUser: env.MAX_ACCOUNTS_PER_USER,
        },
      },
      200,
    );
  })
  .openapi(checkRoute, async (c) => {
    const body = c.req.valid('json');
    if (body.simulated && !(await canBindSimulated(c.get('privyDid')))) {
      return c.json({ error: 'simulated_not_allowed' as const }, 403);
    }
    const result = await verify(body);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json(result.check, 200);
  })
  .openapi(bindRoute, async (c) => {
    const body = c.req.valid('json');
    if (body.simulated && !(await canBindSimulated(c.get('privyDid')))) {
      return c.json({ error: 'simulated_not_allowed' as const }, 403);
    }
    if (!env.CREDENTIALS_MASTER_KEY && !(body.simulated ?? false)) {
      return c.json({ error: 'master_key_required' as const }, 422);
    }
    const result = await verify(body);
    if (!result.ok) return c.json({ error: result.error }, result.status);

    const { check } = result;
    if (!check.valid)
      return c.json({ error: 'invalid_credentials' as const, check }, 422);
    if (check.accountMode === 'classic') {
      return c.json({ error: 'classic_account_unsupported' as const }, 422);
    }
    if (hasBlockedPermissions(check)) {
      return c.json({ error: 'withdraw_permission' as const, check }, 422);
    }
    if (missingEgressIps(check, configuredEgressIps()).length > 0) {
      return c.json({ error: 'ip_whitelist_incomplete' as const, check }, 422);
    }
    const accountRef = check.accountId;
    if (!accountRef) {
      return c.json(
        {
          error: check.permissions.read
            ? ('account_id_unavailable' as const)
            : ('read_permission_required' as const),
        },
        422,
      );
    }

    const user = await ensureUser(c.get('privyDid'));
    const values = {
      label: body.label ?? null,
      simulated: body.simulated ?? false,
      apiKeyMasked: maskApiKey(body.apiKey),
      status: 'active' as const,
      lastCheck: check,
      exchangeAccountRef: check.accountId ?? null,
      ...boundAccountValues(check),
      brokerAffiliation: check.brokerAffiliation ?? null,
      ipWhitelisted:
        check.ipWhitelisted === 'unknown' ? null : check.ipWhitelisted,
      authFaultCode: null,
      authFaultSince: null,
      authFaultLastAt: null,
      authFaultCount: 0,
      authFaultNotice: null,
    };

    const guardArgs = {
      userId: user.id,
      exchange: body.exchange,
      simulated: body.simulated ?? false,
      check,
    };
    const refused = await bindRefusal(db, guardArgs);
    if (refused) {
      console.log(
        `[audit] exchange-account bind refused ${refused} user=${user.id} exchange=${body.exchange} ref=${check.accountId ?? '-'} master=${check.masterAccountId ?? '-'}`,
      );
      return c.json({ error: refused }, 409);
    }

    const simulated = body.simulated ?? false;
    const existing = await findRebindTarget(
      db,
      user.id,
      body.exchange,
      accountRef,
      simulated,
    );

    const plan = planRebind({
      ...(existing
        ? {
            existing: {
              status: existing.status,
              exchangeAccountRef: existing.exchangeAccountRef,
              simulated: existing.simulated,
            },
          }
        : {}),
      checkAccountId: accountRef,
      simulated,
      confirmClear: body.confirmClear ?? false,
      multi: MULTI_ACCOUNTS_PER_EXCHANGE,
    });
    if ('reject' in plan) return c.json({ error: plan.reject }, 409);

    const addsRow = planAddsRow(plan, existing);
    const limitOf = async (conn: Parameters<typeof countBoundAccounts>[0]) =>
      accountLimitHit(
        await countBoundAccounts(conn, {
          userId: user.id,
          exchange: body.exchange,
        }),
        {
          perExchange: env.MAX_ACCOUNTS_PER_EXCHANGE,
          perUser: env.MAX_ACCOUNTS_PER_USER,
        },
        addsRow,
      );
    const preLimit = await limitOf(db);
    if (preLimit) {
      return c.json({ error: 'account_limit' as const, limit: preLimit }, 409);
    }

    const cutover = plan.action === 'cutover';
    const clearReason = plan.action === 'reuse' ? plan.clearReason : null;

    if (cutover && plan.displaces === 'active' && existing) {
      const pending = await hasPendingActivity(existing);
      if (pending === 'yes')
        return c.json({ error: 'pending_activity' as const }, 409);
      if (pending === 'unknown')
        return c.json({ error: 'exchange_unavailable' as const }, 502);

      await reconcileBeforeCredentialLoss(
        existing,
        CUTOVER_RECONCILE_BUDGET_MS,
      );
    }

    const revivable =
      cutover && check.accountId
        ? await db.query.exchangeAccounts.findFirst({
            where: and(
              eq(exchangeAccounts.userId, user.id),
              eq(exchangeAccounts.exchange, body.exchange),
              eq(exchangeAccounts.status, 'unbound'),
              eq(exchangeAccounts.exchangeAccountRef, check.accountId),
              eq(exchangeAccounts.simulated, body.simulated ?? false),
            ),
          })
        : undefined;

    let closedOut = 0;
    const written = await db.transaction(async (tx) => {
      const lockedRefusal = await bindRefusalLocked(tx, guardArgs);
      if (lockedRefusal) return { refused: lockedRefusal } as const;
      await lockUserBinding(tx, user.id);
      const fresh = await findRebindTarget(
        tx,
        user.id,
        body.exchange,
        accountRef,
        simulated,
      );
      if (
        fresh?.id !== existing?.id ||
        (fresh &&
          existing &&
          (fresh.status !== existing.status ||
            fresh.simulated !== existing.simulated ||
            fresh.exchangeAccountRef !== existing.exchangeAccountRef))
      )
        return 'concurrent_bind' as const;
      const lockedLimit = await limitOf(tx);
      if (lockedLimit) return { limit: lockedLimit } as const;
      const target = cutover ? revivable : existing;
      if (!MULTI_ACCOUNTS_PER_EXCHANGE) {
        const others = await countBoundAccounts(tx, {
          userId: user.id,
          exchange: body.exchange,
          excludeIds: [
            target?.id,
            cutover && plan.displaces === 'active' ? existing?.id : undefined,
          ],
        });
        if (others.sameExchange > 0) return 'concurrent_bind' as const;
      }
      if (existing && clearReason)
        await clearExchangeOrderData(tx, existing.id);
      if (cutover && plan.displaces === 'active' && existing) {
        await tx
          .update(exchangeAccounts)
          .set({
            status: 'unbound',
            unboundAt: new Date(),
            credentialsCiphertext: '',
            dekCiphertext: '',
            apiKeyMasked: null,
          })
          .where(eq(exchangeAccounts.id, existing.id));
        await dropAccountMirrors(tx, existing.id);
        closedOut = await closeOutOpenOrders(tx, existing.id);
      }
      const writtenRows = await writeBoundAccount(tx, {
        target,
        userId: user.id,
        exchange: body.exchange,
        credentials: toCredentials(body),
        values,
      });
      await onAccountBoundLocked(tx, {
        userId: user.id,
        exchange: body.exchange,
        simulated,
        accountRef: values.exchangeAccountRef,
        now: new Date(),
      });
      return writtenRows;
    });
    if (written === 'concurrent_bind') {
      return c.json({ error: 'concurrent_bind' as const }, 409);
    }
    if (!Array.isArray(written) && typeof written === 'object') {
      if (written.refused) {
        console.log(
          `[audit] exchange-account bind refused ${written.refused} (locked recheck) user=${user.id} exchange=${body.exchange} ref=${check.accountId ?? '-'} master=${check.masterAccountId ?? '-'}`,
        );
        return c.json({ error: written.refused }, 409);
      }
      return c.json(
        { error: 'account_limit' as const, limit: written.limit },
        409,
      );
    }
    const [row] = written;
    if (!row) throw new Error('bind: upsert returned no row');
    if (existing && clearReason) {
      console.log(
        `[audit] exchange-account ${clearReason} order data cleared user=${user.id} exchange=${body.exchange} account=${existing.id}`,
      );
    }
    if (cutover && existing) {
      console.log(
        `[audit] exchange-account cutover user=${user.id} exchange=${body.exchange} from=${existing.id} (ref=${existing.exchangeAccountRef ?? '-'}) to=${row.id} (ref=${row.exchangeAccountRef ?? '-'}) revived=${revivable ? 'yes' : 'no'} closedOpenOrders=${closedOut}`,
      );
    }
    console.log(
      `[audit] exchange-account ${existing ? 'rebind' : 'bind'} user=${user.id} exchange=${row.exchange} ref=${row.exchangeAccountRef ?? '-'} simulated=${row.simulated}`,
    );
    void collectUserSignals(c, user.id);
    return c.json(toApiShape(row), 200);
  })
  .openapi(pendingActivityRoute, async (c) => {
    const { id } = c.req.valid('param');
    const user = await ensureUser(c.get('privyDid'));
    const row = await db.query.exchangeAccounts.findFirst({
      where: and(
        eq(exchangeAccounts.id, id),
        eq(exchangeAccounts.userId, user.id),
      ),
    });
    if (!row || row.status === 'unbound')
      return c.json({ error: 'not_found' as const }, 404);
    const activity = await countPendingActivity(row);
    if (activity.verdict !== 'counted')
      return c.json({ error: 'exchange_unavailable' as const }, 502);
    return c.json(
      { openOrders: activity.openOrders, positions: activity.positions },
      200,
    );
  })
  .openapi(updateRoute, async (c) => {
    const { id } = c.req.valid('param');
    const { label } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const [row] = await db
      .update(exchangeAccounts)
      .set({ label: label === '' ? null : label })
      .where(
        and(
          eq(exchangeAccounts.id, id),
          eq(exchangeAccounts.userId, user.id),
          ne(exchangeAccounts.status, 'unbound'),
        ),
      )
      .returning();
    if (!row) return c.json({ error: 'not_found' as const }, 404);
    return c.json(toApiShape(row), 200);
  })
  .openapi(unbindRoute, async (c) => {
    const { id } = c.req.valid('param');
    const user = await ensureUser(c.get('privyDid'));
    const target = await db.query.exchangeAccounts.findFirst({
      where: and(
        eq(exchangeAccounts.id, id),
        eq(exchangeAccounts.userId, user.id),
        eq(exchangeAccounts.status, 'active'),
      ),
    });
    if (target) {
      await reconcileBeforeCredentialLoss(target, UNBIND_RECONCILE_BUDGET_MS);
    }
    const row = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(exchangeAccounts)
        .set({
          status: 'unbound',
          unboundAt: new Date(),
          credentialsCiphertext: '',
          dekCiphertext: '',
          apiKeyMasked: null,
        })
        .where(
          and(
            eq(exchangeAccounts.id, id),
            eq(exchangeAccounts.userId, user.id),
          ),
        )
        .returning();
      if (!updated) return undefined;
      await dropAccountMirrors(tx, updated.id);
      return updated;
    });
    if (!row) return c.json({ error: 'not_found' as const }, 404);
    console.log(
      `[audit] exchange-account unbind user=${user.id} exchange=${row.exchange} ref=${row.exchangeAccountRef ?? '-'}`,
    );
    return c.json({ ok: true }, 200);
  });
