import type {
  PriceAlert,
  PriceAlertAnchor,
  PriceAlertLineTarget,
  PriceAlertPatch,
} from '@hoko/schemas';

const CLEARABLE = ['name', 'note', 'activeWindow', 'end'] as const;

export function applyAlertPatch(
  a: PriceAlert,
  patch: PriceAlertPatch,
  now: number,
): PriceAlert {
  const merged = { ...a } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    merged[k] = v;
  }
  for (const k of CLEARABLE) {
    if (k in patch && !patch[k]) delete merged[k];
  }
  const next = merged as PriceAlert;
  const rearmed =
    JSON.stringify(next.target) !== JSON.stringify(a.target) ||
    next.condition !== a.condition;
  if (!rearmed) return next;
  const { lastBarStart: _, ...rest } = next;
  return { ...rest, armedAt: now };
}

export function pauseAlert(a: PriceAlert): PriceAlert | null {
  return a.status === 'active' ? { ...a, status: 'paused' } : null;
}

export function resumeAlert(a: PriceAlert): PriceAlert | null {
  return a.status === 'paused' ? { ...a, status: 'active' } : null;
}

export function rearmAlert(a: PriceAlert, now: number): PriceAlert | null {
  if (a.status !== 'triggered' && a.status !== 'expired') return null;
  if (a.end?.kind === 'at' && now >= a.end.at) return null;
  const { triggeredAt: _t, lastBarStart: _b, triggerCount: _c, ...rest } = a;
  return { ...rest, status: 'active', armedAt: now };
}

export function moveLineAnchors(
  a: PriceAlert,
  anchors: PriceAlertAnchor[],
  extra: Partial<Pick<PriceAlertLineTarget, 'extend' | 'scale'>> = {},
): PriceAlert | null {
  if (a.target.kind !== 'line') return null;
  const target = { ...a.target, anchors, ...extra };
  if (JSON.stringify(target) === JSON.stringify(a.target)) return null;
  return { ...a, target };
}

export function recordAlertFiring(
  cur: PriceAlert,
  firing: {
    firedAt: number;
    barStart?: number | undefined;
  },
): PriceAlert | null {
  if (cur.status !== 'active') return null;
  if ((cur.armedAt ?? 0) > firing.firedAt) return null;
  const f = cur.frequency;
  const last = cur.lastTriggeredAt;
  if (last !== undefined && last >= firing.firedAt) return null;
  if (
    f.kind === 'every' &&
    last !== undefined &&
    last >= (cur.armedAt ?? 0) &&
    firing.firedAt - last < f.cooldownSec * 1000
  ) {
    return null;
  }
  if (f.kind === 'perBar') {
    if (firing.barStart === undefined) return null;
    if (firing.barStart === cur.lastBarStart) return null;
  }
  const count = (cur.triggerCount ?? 0) + 1;
  const done =
    f.kind === 'once' || (cur.end?.kind === 'count' && count >= cur.end.count);
  return {
    ...cur,
    lastTriggeredAt: firing.firedAt,
    triggerCount: count,
    ...(f.kind === 'perBar' && firing.barStart !== undefined
      ? { lastBarStart: firing.barStart }
      : {}),
    ...(done ? { status: 'triggered', triggeredAt: firing.firedAt } : {}),
  };
}
