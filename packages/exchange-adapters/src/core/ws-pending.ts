export interface PendingOp<A> {
  op: 'subscribe' | 'unsubscribe';
  arg: A;
}

export function drainPending<A>(
  pending: PendingOp<A>[],
  maxMessages: number,
  argsPerMessage: number,
): { op: PendingOp<A>['op']; args: A[] }[] {
  const out: { op: PendingOp<A>['op']; args: A[] }[] = [];
  while (pending.length && out.length < maxMessages) {
    const op = pending[0]?.op;
    if (op === undefined) break;
    const args: A[] = [];
    while (
      pending.length &&
      args.length < argsPerMessage &&
      pending[0]?.op === op
    ) {
      const item = pending.shift();
      if (item) args.push(item.arg);
    }
    out.push({ op, args });
  }
  return out;
}
