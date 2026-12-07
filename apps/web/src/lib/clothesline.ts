export const ROPE_EDGE_Y = 20;
export const ROPE_SAG = 20;
export const PIN_GRIP = 10;

export const NAV_CARD_W = 100;
export const NAV_GAP = 28;
export const COMPACT_CARD_W = 84;
export const COMPACT_GAP = 16;
export const TOOL_SIZE = 44;
export const TOOL_GAP = 14;
export const TOOL_INSET = 48;
export const CLUSTER_GAP = 32;
const MIN_LEFT = 16;

export function ropeY(x: number, width: number): number {
  if (width <= 0) return ROPE_EDGE_Y;
  const u = Math.min(1, Math.max(0, x / width));
  return ROPE_EDGE_Y + 4 * ROPE_SAG * u * (1 - u);
}

export function ropePath(width: number): string {
  return `M -12 ${ROPE_EDGE_Y} Q ${width / 2} ${ROPE_EDGE_Y + 2 * ROPE_SAG} ${width + 12} ${ROPE_EDGE_Y}`;
}

export interface ClotheslineLayout {
  cardW: number;
  navX: number[];
  toolX: number[];
  left: number;
  right: number;
}

function span(count: number, size: number, gap: number): number {
  return count <= 0 ? 0 : count * size + (count - 1) * gap;
}

function centres(left: number, count: number, size: number, gap: number) {
  return Array.from(
    { length: count },
    (_, i) => left + i * (size + gap) + size / 2,
  );
}

export function clotheslineLayout(
  width: number,
  navCount: number,
  toolCount: number,
): ClotheslineLayout {
  const toolsSpan = span(toolCount, TOOL_SIZE, TOOL_GAP);
  const toolsLeft = width - TOOL_INSET - toolsSpan;
  const navSpan = span(navCount, NAV_CARD_W, NAV_GAP);
  const navLeft = width / 2 - navSpan / 2;
  const fits =
    navLeft >= MIN_LEFT &&
    (toolCount === 0 || navLeft + navSpan + CLUSTER_GAP <= toolsLeft);
  if (fits) {
    const navX = centres(navLeft, navCount, NAV_CARD_W, NAV_GAP);
    const toolX = centres(toolsLeft, toolCount, TOOL_SIZE, TOOL_GAP);
    return {
      cardW: NAV_CARD_W,
      navX,
      toolX,
      left: navLeft,
      right: toolCount > 0 ? toolsLeft + toolsSpan : navLeft + navSpan,
    };
  }
  const compactSpan = span(navCount, COMPACT_CARD_W, COMPACT_GAP);
  const total = compactSpan + (toolCount > 0 ? CLUSTER_GAP + toolsSpan : 0);
  const left = Math.max(MIN_LEFT, width / 2 - total / 2);
  const navX = centres(left, navCount, COMPACT_CARD_W, COMPACT_GAP);
  const toolX = centres(
    left + compactSpan + CLUSTER_GAP,
    toolCount,
    TOOL_SIZE,
    TOOL_GAP,
  );
  return { cardW: COMPACT_CARD_W, navX, toolX, left, right: left + total };
}

export const DESKTOP_AUTO_HIDE_QUERIES = [
  '(min-width: 768px)',
  '(hover: hover) and (pointer: fine)',
] as const;

export function isDesktopAutoHide(
  matches: (query: string) => boolean | undefined,
): boolean {
  return DESKTOP_AUTO_HIDE_QUERIES.every((q) => matches(q) === true);
}

export function isIpad(userAgent: string, maxTouchPoints: number): boolean {
  return (
    /iPad/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
  );
}

export type TopBarAutoHideMode = 'desktop' | 'ipad';

export function topBarAutoHideMode(env: {
  matches: (query: string) => boolean | undefined;
  ipad: boolean;
}): TopBarAutoHideMode | null {
  if (env.ipad) {
    return env.matches('(min-width: 768px)') === true ? 'ipad' : null;
  }
  return isDesktopAutoHide(env.matches) ? 'desktop' : null;
}
