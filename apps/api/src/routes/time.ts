import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';

const timeRoute = createRoute({
  method: 'get',
  path: '/',
  responses: {
    200: {
      description: '服务端当前时间（epoch 毫秒），供图表倒计时与时钟校正',
      content: {
        'application/json': {
          schema: z.object({ now: z.number().int() }),
        },
      },
    },
  },
});

export const timeRoutes = new OpenAPIHono().openapi(timeRoute, (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ now: Date.now() }, 200);
});
