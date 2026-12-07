import type { Db, Tx } from '@hoko/db';
import { instanceIdentity } from '@hoko/db/paper';

export type InstanceKind = 'live' | 'paper';

type Conn = Db | Tx;

export interface InstanceKindReading {
  kind: InstanceKind;
  stamped: boolean;
}

export class InstanceKindMismatchError extends Error {
  constructor(
    readonly expected: InstanceKind,
    readonly actual: InstanceKindReading,
  ) {
    super(
      `instance kind mismatch: this process is '${expected}', the database is '${actual.kind}'${
        actual.stamped ? '' : ' (unstamped, read as live)'
      }`,
    );
    this.name = 'InstanceKindMismatchError';
  }
}

export async function readInstanceKind(
  conn: Conn,
): Promise<InstanceKindReading> {
  const [row] = await conn
    .select({ kind: instanceIdentity.kind })
    .from(instanceIdentity)
    .limit(1);
  return row
    ? { kind: row.kind, stamped: true }
    : { kind: 'live', stamped: false };
}

export async function assertInstanceKind(
  conn: Conn,
  expected: InstanceKind,
): Promise<InstanceKindReading> {
  const reading = await readInstanceKind(conn);
  if (reading.kind !== expected) {
    throw new InstanceKindMismatchError(expected, reading);
  }
  return reading;
}

export async function stampInstanceKind(
  conn: Conn,
  kind: InstanceKind,
): Promise<void> {
  await conn.insert(instanceIdentity).values({ kind }).onConflictDoNothing();
  await assertInstanceKind(conn, kind);
}

export type IdentityVerdict =
  | { ok: true; note?: string }
  | { ok: false; reason: string };

export function judgeInstanceIdentity(
  paper: boolean,
  reading: InstanceKindReading,
): IdentityVerdict {
  if (paper) {
    if (reading.stamped && reading.kind === 'paper') return { ok: true };
    return {
      ok: false,
      reason: reading.stamped
        ? `HOKO_PAPER=1 but the database is stamped '${reading.kind}': refusing to run a paper process on it`
        : 'HOKO_PAPER=1 but the database carries no instance stamp (reads as live): stamp the paper database once (`bun apps/api/scripts/paper/check-instance.ts --stamp paper`, #1903) before starting',
    };
  }
  if (reading.kind === 'paper') {
    return {
      ok: false,
      reason:
        "the database is stamped 'paper' but HOKO_PAPER is not set: refusing to run a live process on the paper database",
    };
  }
  return reading.stamped
    ? { ok: true }
    : {
        ok: true,
        note: 'database carries no instance stamp; running as live',
      };
}
