import type { ConditionalOrderView, OptionPanelPosition } from '@hoko/schemas';

export type OptionRowTpslTarget =
  | { kind: 'set'; position: OptionPanelPosition }
  | { kind: 'legacy'; amendable: boolean };

export function optionRowTpslEditTarget(
  legs: readonly ConditionalOrderView[],
  positions: readonly OptionPanelPosition[],
  openOrderIds: ReadonlySet<string> | undefined,
): OptionRowTpslTarget {
  const live = legs.filter(
    (l) => l.status === 'pending' || l.status === 'active',
  );
  const head = live[0];
  if (
    !head ||
    live.some(
      (l) => l.marketType !== 'option' || (l.kind !== 'tp' && l.kind !== 'sl'),
    )
  ) {
    return { kind: 'legacy', amendable: true };
  }
  const positionScoped = live.some((l) => l.scope === 'position');
  const position = positions.find(
    (p) =>
      p.side === 'long' &&
      Number(p.quantity) > 0 &&
      p.accountId === head.accountId &&
      p.ref.exchange === head.exchange &&
      p.ref.symbol === head.symbol,
  );
  if (!position) return { kind: 'legacy', amendable: !positionScoped };
  if (positionScoped) return { kind: 'set', position };
  const setCanTake = live.every(
    (l) =>
      l.status === 'active' &&
      l.sourceOrderId !== undefined &&
      openOrderIds !== undefined &&
      !openOrderIds.has(l.sourceOrderId),
  );
  return setCanTake
    ? { kind: 'set', position }
    : { kind: 'legacy', amendable: true };
}
