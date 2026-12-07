import { AuthError, authFailureCode } from '@hoko/exchange-adapters';
import { recordAccountFault } from '@hoko/notifications';
import { db } from './db';

export function noteEngineAuthFailure(
  accountId: string,
  err: unknown,
  opts: { background?: boolean } = {},
): void {
  if (!(err instanceof AuthError)) return;
  void recordAccountFault(db, {
    accountId,
    code: authFailureCode(err),
    background: opts.background ?? true,
  });
}
