import type { Bounds } from './geometry';

export function appHeaderBottom(): number {
  const header = document.querySelector('[data-app-header]');
  return Math.max(0, Math.round(header?.getBoundingClientRect().bottom ?? 0));
}

export function appStatusBarTop(): number {
  const rect = document
    .querySelector('[data-app-statusbar]')
    ?.getBoundingClientRect();
  return rect && rect.height > 0 ? Math.round(rect.top) : window.innerHeight;
}

export function floatViewportBounds(): Required<Bounds> {
  const top = appHeaderBottom();
  return {
    left: 0,
    top,
    width: document.documentElement.clientWidth || window.innerWidth,
    height: Math.max(0, appStatusBarTop() - top),
  };
}
