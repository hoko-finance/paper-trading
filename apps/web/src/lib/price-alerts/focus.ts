import type { PriceAlertEnv } from '@hoko/schemas';

export const FOCUS_TTL_MS = 15_000;

export interface DrawingFocusRequest {
  env: PriceAlertEnv;
  symbol: string;
  drawingId: string;
  at: number;
}

let pending: DrawingFocusRequest | null = null;
const listeners = new Set<() => void>();

export function requestDrawingFocus(
  req: Omit<DrawingFocusRequest, 'at'>,
  now: number = Date.now(),
): void {
  pending = { ...req, at: now };
  for (const l of listeners) l();
}

export function onDrawingFocusRequest(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function takeDrawingFocus(
  scope: { env: PriceAlertEnv; symbol: string } | null,
  has: (drawingId: string) => boolean,
  now: number = Date.now(),
): string | undefined {
  const p = pending;
  if (!p) return undefined;
  if (now - p.at > FOCUS_TTL_MS) {
    pending = null;
    return undefined;
  }
  if (!scope || scope.env !== p.env || scope.symbol !== p.symbol) {
    return undefined;
  }
  if (!has(p.drawingId)) return undefined;
  pending = null;
  return p.drawingId;
}

export function resetDrawingFocus(): void {
  pending = null;
  listeners.clear();
}
