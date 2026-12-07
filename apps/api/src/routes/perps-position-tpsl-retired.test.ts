import { describe, expect, test } from 'bun:test';
import { OpenAPIHono } from '@hono/zod-openapi';
import { perpsRoutes } from './perps';

const app = new OpenAPIHono().route('/perps', perpsRoutes);

async function post(path: string) {
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  return res.status;
}

describe('POST /perps/positions/tpsl retired (#1489)', () => {
  test('the per-lot attach is not a route any more', async () => {
    expect(await post('/perps/positions/tpsl')).toBe(404);
  });

  test.each([
    '/perps/positions/tpsl/amend',
    '/perps/positions/tpsl/cancel',
    '/perps/positions/tpsl/cancel-all',
    '/perps/positions/protection',
  ])('%s is still served', async (path) => {
    const status =
      path === '/perps/positions/protection'
        ? (
            await app.request(path, {
              method: 'PUT',
              headers: { 'content-type': 'application/json' },
              body: '{}',
            })
          ).status
        : await post(path);
    expect([400, 401]).toContain(status);
  });
});
