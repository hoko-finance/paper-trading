import type { RulesSideShape } from '@hoko/schemas';

export interface PerpSubLotStage {
  kind: 'tp' | 'sl';
  stage: number | 'tail' | 'whole';
  ratio: number;
  qty: number;
}

export function perpSubLotStagesOf(
  shape: { tp: RulesSideShape; sl: RulesSideShape },
  baseQty: number,
  lotSize: number,
  minSize = 0,
): PerpSubLotStage[] {
  if (!(baseQty > 0) || !(lotSize > 0)) return [];
  const minBase = Math.max(minSize, lotSize);
  const out: PerpSubLotStage[] = [];
  const push = (
    kind: 'tp' | 'sl',
    stage: PerpSubLotStage['stage'],
    ratio: number,
  ) => {
    if (!(ratio > 0)) return;
    const qty = (baseQty * ratio) / 100;
    const floored = Math.floor((qty / lotSize) * (1 + 1e-9)) * lotSize;
    if (floored + 1e-12 < minBase) out.push({ kind, stage, ratio, qty });
  };
  for (const kind of ['tp', 'sl'] as const) {
    const side = shape[kind];
    if (side.mode === 'none') continue;
    if (side.mode === 'staged') {
      side.stages.forEach((st, i) => {
        push(kind, i, Number(st.ratio));
      });
      if (side.tail) push(kind, 'tail', Number(side.tail.ratio));
    } else {
      push(
        kind,
        'whole',
        side.mode === 'trailing' && side.partial
          ? Number(side.rule.ratio)
          : 100,
      );
    }
  }
  return out;
}
