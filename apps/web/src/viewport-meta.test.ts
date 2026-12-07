import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const html = readFileSync(join(import.meta.dir, '..', 'index.html'), 'utf8');
const boot = readFileSync(
  join(import.meta.dir, '..', 'public', 'boot.js'),
  'utf8',
);

const staticMeta = (() => {
  const m = html.match(/<meta\s+name="viewport"\s+content="([^"]*)"\s*\/?>/);
  if (!m?.[1]) throw new Error('index.html 里找不到 viewport meta');
  return m[1];
})();

const iosContent = (() => {
  const m = boot.match(/meta\.content\s*=\s*\n?\s*'([^']*)'/);
  if (!m?.[1])
    throw new Error('public/boot.js 里找不到 iOS 分支的 viewport 字符串');
  return m[1];
})();

describe('viewport meta (#212)', () => {
  test('the static meta has no zoom lock: Android / desktop keep pinch zoom', () => {
    expect(staticMeta).toContain('width=device-width');
    expect(staticMeta).toContain('viewport-fit=cover');
    expect(staticMeta).not.toContain('maximum-scale');
    expect(staticMeta).not.toContain('user-scalable');
  });

  test('the iOS branch has the zoom lock and keeps the substring the PWA first-frame calibration relies on', () => {
    expect(iosContent).toContain('user-scalable=no');
    expect(iosContent).toContain('viewport-fit=cover');
    expect(iosContent).toContain('maximum-scale=1.0,');
  });

  test('the hook still matches on the same substring', () => {
    const hook = readFileSync(
      join(import.meta.dir, 'hooks', 'use-standalone-viewport.ts'),
      'utf8',
    );
    expect(hook).toContain("includes('maximum-scale=1.0,')");
  });
});

describe('index.html and CSP', () => {
  const code = html.replace(/<!--[\s\S]*?-->/g, '');

  test('no inline scripts', () => {
    const scripts = [
      ...code.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g),
    ];
    for (const [, attrs, body] of scripts) {
      expect(attrs).toContain('src=');
      expect(body?.trim()).toBe('');
    }
  });

  test('boot.js loads as a synchronous script before the entry module', () => {
    const tag = code.match(/<script\b[^>]*src="\/boot\.js"[^>]*>/)?.[0];
    expect(tag).toBeDefined();
    expect(tag).not.toMatch(/type="module"|\bdefer\b|\basync\b/);
    expect(code.indexOf('/boot.js')).toBeLessThan(
      code.indexOf('type="module"'),
    );
    expect(boot).toContain('jitless: true');
  });
});
