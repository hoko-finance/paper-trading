export function pickAccountRow<R>(
  rows: readonly R[],
  accountId: string | undefined,
): R | 'account_required' | undefined {
  if (!accountId && rows.length > 1) return 'account_required';
  return rows[0];
}
