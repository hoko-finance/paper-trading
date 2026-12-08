export const PLAYBOOK_DOCK_MIN = 280;
export const PLAYBOOK_DOCK_MAX = 720;
export const PLAYBOOK_DOCK_DEFAULT = 380;
export const PLAYBOOK_DOCK_CHART_MIN = 420;
export const PLAYBOOK_DOCK_GAP = 12;

export const PLAYBOOK_DOCK_KEY = 'hoko-playbook-dock:v1';

export function dockFits(areaWidth: number): boolean {
  return (
    areaWidth >= PLAYBOOK_DOCK_MIN + PLAYBOOK_DOCK_GAP + PLAYBOOK_DOCK_CHART_MIN
  );
}

export function dockMaxWidth(areaWidth: number): number {
  return Math.max(
    PLAYBOOK_DOCK_MIN,
    Math.min(
      PLAYBOOK_DOCK_MAX,
      areaWidth - PLAYBOOK_DOCK_GAP - PLAYBOOK_DOCK_CHART_MIN,
    ),
  );
}

export function fitDockWidth(width: number, areaWidth: number): number {
  return Math.round(
    Math.min(Math.max(width, PLAYBOOK_DOCK_MIN), dockMaxWidth(areaWidth)),
  );
}

export function readPlaybookDockWidth(): number {
  try {
    const raw = localStorage.getItem(PLAYBOOK_DOCK_KEY);
    if (!raw) return PLAYBOOK_DOCK_DEFAULT;
    const v = JSON.parse(raw) as { width?: unknown };
    return typeof v.width === 'number' && Number.isFinite(v.width)
      ? v.width
      : PLAYBOOK_DOCK_DEFAULT;
  } catch {
    return PLAYBOOK_DOCK_DEFAULT;
  }
}

export function writePlaybookDockWidth(width: number): void {
  try {
    localStorage.setItem(
      PLAYBOOK_DOCK_KEY,
      JSON.stringify({ width: Math.round(width) }),
    );
  } catch {}
}
