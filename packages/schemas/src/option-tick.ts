export interface OptionTickStepLike {
  abovePrice: number | string;
  tickSize: number | string;
}

export interface OptionTickStepOptions {
  inclusive?: boolean;
}

export function optionTickStepIndex(
  steps: readonly OptionTickStepLike[] | undefined,
  price: number,
  baseTick: number,
  opts?: OptionTickStepOptions,
): number {
  if (!steps?.length) return -1;
  if (!Number.isFinite(price) || price < 0) return -1;
  const inclusive = opts?.inclusive !== false;
  let tick = baseTick > 0 ? baseTick : 0;
  let hitIndex = -1;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step) continue;
    const above = Number(step.abovePrice);
    const stepTick = Number(step.tickSize);
    if (!Number.isFinite(above) || !(stepTick > 0)) continue;
    const hit = inclusive ? price >= above : price > above;
    if (hit && stepTick > tick) {
      tick = stepTick;
      hitIndex = i;
    }
  }
  return hitIndex;
}
