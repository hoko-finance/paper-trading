import type { Bounds, Rect, Size } from '@/lib/floating/geometry';

export const PLAYBOOK_FLOAT_MIN: Size = { width: 360, height: 280 };

const DEFAULT_SIZE: Size = { width: 640, height: 520 };
const DEFAULT_MARGIN = 24;

export const PLAYBOOK_FLOAT_KEY = 'hoko-playbook-float:v1';

export function readPlaybookFloatRect(): Rect | null {
  try {
    const raw = localStorage.getItem(PLAYBOOK_FLOAT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Record<string, unknown>;
    const nums = [v.x, v.y, v.width, v.height];
    if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return null;
    }
    return {
      x: v.x as number,
      y: v.y as number,
      width: v.width as number,
      height: v.height as number,
    };
  } catch {
    return null;
  }
}

export function writePlaybookFloatRect(rect: Rect): void {
  try {
    localStorage.setItem(PLAYBOOK_FLOAT_KEY, JSON.stringify(rect));
  } catch {}
}

export function defaultPlaybookFloatRect(area: Required<Bounds>): Rect {
  const width = Math.min(DEFAULT_SIZE.width, area.width - 2 * DEFAULT_MARGIN);
  const height = Math.min(
    DEFAULT_SIZE.height,
    area.height - 2 * DEFAULT_MARGIN,
  );
  return {
    x: area.left + area.width - width - DEFAULT_MARGIN,
    y: area.top + DEFAULT_MARGIN,
    width,
    height,
  };
}
