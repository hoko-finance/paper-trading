export function floorToStep(v: number, step: number, dp: number): number {
  if (!(step > 0) || !Number.isFinite(v)) return v;
  return Number((gridIndex(v, step, Math.floor) * step).toFixed(dp));
}

export function ceilToStep(v: number, step: number, dp: number): number {
  if (!(step > 0) || !Number.isFinite(v)) return v;
  return Number((gridIndex(v, step, Math.ceil) * step).toFixed(dp));
}

function gridIndex(
  v: number,
  step: number,
  round: (r: number) => number,
): number {
  const r = v / step;
  const near = Math.round(r);
  return Math.abs(r - near) < 1e-9 * Math.max(1, Math.abs(near))
    ? near
    : round(r);
}

export function snapToStep(v: number, step: number, dp: number): number {
  if (!(step > 0) || !Number.isFinite(v)) return v;
  return Number((Math.round(v / step) * step).toFixed(dp));
}

export function snapToStepAtLeastOne(
  v: number,
  step: number,
  dp: number,
): number {
  if (!(step > 0) || !Number.isFinite(v)) return v;
  const snapped = Math.round(v / step) * step;
  return Number((snapped < step ? step : snapped).toFixed(dp));
}
