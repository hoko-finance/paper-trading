import { expect, test } from 'bun:test';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import { OpenAPIHono } from '@hono/zod-openapi';

test.skipIf(PAPER_ONLY_BUILD)(
  'without HOKO_PAPER the route table is unchanged',
  async () => {
    expect(process.env.HOKO_PAPER ?? '').toBe('');
    const { app } = await import('../app');
    const { registerCloudRoutes } = await import('../cloud-routes');
    const seam = new OpenAPIHono();
    registerCloudRoutes(seam);
    const fromSeam = new Set(seam.routes.map((r) => `${r.method} ${r.path}`));
    const table = app.routes
      .map((r) => `${r.method} ${r.path}`)
      .filter((line) => !fromSeam.has(line));
    expect(table).toMatchSnapshot();
  },
);
