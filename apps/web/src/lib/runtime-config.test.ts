import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePrivyAppId } from './runtime-config';

describe('resolvePrivyAppId', () => {
  test('runtime config wins over the build-time value', () => {
    expect(resolvePrivyAppId({ privyAppId: 'rt-app' }, 'build-app')).toBe(
      'rt-app',
    );
  });

  test('no runtime config falls back to the build-time value', () => {
    expect(resolvePrivyAppId(undefined, 'build-app')).toBe('build-app');
    expect(resolvePrivyAppId({}, 'build-app')).toBe('build-app');
  });

  test('an empty runtime value turns login off, even over a build-time one', () => {
    expect(resolvePrivyAppId({ privyAppId: '' }, 'build-app')).toBeUndefined();
    expect(resolvePrivyAppId({ privyAppId: '  ' }, '')).toBeUndefined();
  });

  test('nothing configured anywhere = undefined', () => {
    expect(resolvePrivyAppId({}, '')).toBeUndefined();
  });
});

describe('config.js wiring', () => {
  const web = join(import.meta.dir, '../..');

  test('index.html loads /config.js synchronously before boot.js and the entry module', () => {
    const html = readFileSync(join(web, 'index.html'), 'utf8');
    const config = html.indexOf('<script src="/config.js"></script>');
    expect(config).toBeGreaterThan(-1);
    expect(config).toBeLessThan(html.indexOf('<script src="/boot.js">'));
    expect(config).toBeLessThan(
      html.indexOf('<script type="module" src="/src/main.tsx">'),
    );
  });

  test('the Service Worker never precaches config.js', () => {
    const vite = readFileSync(join(web, 'vite.config.ts'), 'utf8');
    const ignores = vite.match(/globIgnores:\s*\[([^\]]*)\]/)?.[1] ?? '';
    expect(ignores).toContain("'config.js'");
  });
});
