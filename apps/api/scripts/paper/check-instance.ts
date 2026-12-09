import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb, type Db, schema, type Tx } from '@hoko/db';
import {
  type InstanceKind,
  type InstanceKindReading,
  readInstanceKind,
  stampInstanceKind,
} from '@hoko/paper-venue';
import { count, isNull, ne, or } from 'drizzle-orm';
import { parseDotenv } from '../../src/lib/dotenv';

const PAPER_ACCOUNT_REF = 'paper';

export type InstanceWord = InstanceKind | 'unstamped';

export type CheckInstanceResult =
  | { ok: true; kind: InstanceWord; stamped: boolean }
  | { ok: false; reason: string };

export interface DataCounts {
  users: number;
  nonPaperAccounts: number;
}

export async function readDataCounts(db: Db | Tx): Promise<DataCounts> {
  const t = schema.exchangeAccounts;
  const [users] = await db.select({ n: count() }).from(schema.users);
  const [nonPaper] = await db
    .select({ n: count() })
    .from(t)
    .where(
      or(
        isNull(t.exchangeAccountRef),
        ne(t.exchangeAccountRef, PAPER_ACCOUNT_REF),
      ),
    );
  return { users: users?.n ?? 0, nonPaperAccounts: nonPaper?.n ?? 0 };
}

export type StampPlan =
  | { action: 'none'; kind: InstanceWord }
  | { action: 'stamp'; kind: InstanceKind }
  | { action: 'refuse'; reason: string };

export function planStamp(
  reading: InstanceKindReading,
  stamp: InstanceKind | undefined,
  counts: DataCounts,
): StampPlan {
  const word: InstanceWord = reading.stamped ? reading.kind : 'unstamped';
  if (!stamp) return { action: 'none', kind: word };
  if (reading.stamped) {
    return reading.kind === stamp
      ? { action: 'none', kind: word }
      : {
          action: 'refuse',
          reason: `数据库已盖章为 '${reading.kind}'，拒绝改成 '${stamp}'（身份戳一经写入永不改写）`,
        };
  }
  if (stamp === 'paper' && counts.users > 0) {
    const lines = [
      `hoko.users 有 ${counts.users} 行（新的模拟盘库在盖章前不可能有用户：api / engine 都拒绝以 paper 身份在未盖章的库上启动）`,
      ...(counts.nonPaperAccounts > 0
        ? [
            `hoko.exchange_accounts 有 ${counts.nonPaperAccounts} 行不是模拟交易账户（真实绑定的 Key）`,
          ]
        : []),
    ];
    return {
      action: 'refuse',
      reason: `拒绝给这个库盖 'paper'：它是实盘库或被用过的库\n  - ${lines.join('\n  - ')}`,
    };
  }
  return { action: 'stamp', kind: stamp };
}

export async function checkInstance(
  db: Db | Tx,
  stamp?: InstanceKind,
): Promise<CheckInstanceResult> {
  const reading = await readInstanceKind(db);
  const counts =
    stamp === 'paper' && !reading.stamped
      ? await readDataCounts(db)
      : { users: 0, nonPaperAccounts: 0 };
  const plan = planStamp(reading, stamp, counts);
  if (plan.action === 'refuse') return { ok: false, reason: plan.reason };
  if (plan.action === 'none') {
    return { ok: true, kind: plan.kind, stamped: false };
  }
  await stampInstanceKind(db, plan.kind);
  return { ok: true, kind: plan.kind, stamped: true };
}

function describeTarget(url: string): string {
  const u = new URL(url);
  return `${decodeURIComponent(u.username)}@${u.hostname}:${u.port || '5432'}${u.pathname}`;
}

export function loadRootDotenv(): void {
  let text: string;
  try {
    text = readFileSync(
      fileURLToPath(new URL('../../../../.env', import.meta.url)),
      'utf8',
    );
  } catch {
    return;
  }
  for (const [key, value] of Object.entries(parseDotenv(text))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const USAGE =
  '用法：bun apps/api/scripts/paper/check-instance.ts [--stamp paper|live]';

async function main(argv: string[]): Promise<number> {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.error(USAGE);
    return 0;
  }
  const joined = argv.join('=');
  let stamp: InstanceKind | undefined;
  if (joined === '--stamp=paper' || joined === '--stamp=live') {
    stamp = joined === '--stamp=paper' ? 'paper' : 'live';
  } else if (argv.length) {
    console.error(`参数不对：${argv.join(' ')}\n${USAGE}`);
    return 2;
  }

  loadRootDotenv();
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL 未设置（读仓库根 .env）');
    return 2;
  }
  console.error(`[check-instance] 目标库 ${describeTarget(url)}`);
  const db = createDb(url, { max: 1 });
  try {
    const result = await checkInstance(db, stamp);
    if (!result.ok) {
      console.error(`[check-instance] ${result.reason}`);
      return 1;
    }
    if (result.stamped) {
      console.error(`[check-instance] 已盖章：${result.kind}`);
    }
    console.log(result.kind);
    return 0;
  } finally {
    await db.$client.end({ timeout: 5 });
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
