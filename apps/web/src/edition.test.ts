import { expect, test } from 'bun:test';
import {
  EDITION_DESKTOP_NAV,
  EDITION_PUBLIC_ROUTES,
  EDITION_ROUTES,
  EDITION_SETTINGS_ENTRIES,
} from './edition';

const paths = new Set(EDITION_ROUTES.map((r) => r.path));

test('routes open before login stay mounted after login (otherwise the same link 404s after login)', () => {
  for (const r of EDITION_PUBLIC_ROUTES) expect(paths).toContain(r.path);
});

test('navigation and settings entries all point to routes mounted in the seam', () => {
  for (const n of EDITION_DESKTOP_NAV) expect(paths).toContain(n.to);
  for (const e of EDITION_SETTINGS_ENTRIES) expect(paths).toContain(e.to);
});

test('route paths are unique (only the first duplicated path in Routes takes effect)', () => {
  expect(paths.size).toBe(EDITION_ROUTES.length);
});
