import { AuthError } from '@hoko/exchange-adapters';
import {
  clearAccountFault,
  inFaultBackoff,
  recordAccountFault,
} from '@hoko/notifications';
import { authFailureCode } from './auth-failure';
import { db } from './db';

type FaultRow = {
  id: string;
  authFaultCode: string | null;
  authFaultLastAt: Date | null;
  authFaultCount: number;
};

export function autoSyncBlockedBy(
  account: FaultRow,
  force: boolean | undefined,
): string | undefined {
  if (force) return undefined;
  return inFaultBackoff(account, Date.now())
    ? (account.authFaultCode ?? undefined)
    : undefined;
}

export function noteSyncFailure(
  accountId: string,
  err: unknown,
  background: boolean,
): void {
  if (!(err instanceof AuthError)) return;
  void recordAccountFault(db, {
    accountId,
    code: authFailureCode(err),
    background,
  });
}

export function noteSyncSuccess(account: FaultRow): void {
  if (account.authFaultCode) void clearAccountFault(db, account.id);
}
