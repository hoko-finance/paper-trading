import { OpenAPIHono } from '@hono/zod-openapi';
import { type AuthEnv, requireAuth } from '../middleware/auth';

const router = new OpenAPIHono<AuthEnv>();
router.use('*', requireAuth);

export const copyTradingRoutes = router
  .get('/traders', (c) => {
    return c.json({ error: 'TODO' }, 501);
  })
  .get('/traders/:id', (c) => {
    return c.json({ error: 'TODO' }, 501);
  })
  .post('/follows', (c) => {
    return c.json({ error: 'TODO' }, 501);
  })
  .post('/follows/:id/pause', (c) => {
    return c.json({ error: 'TODO' }, 501);
  })
  .get('/follows/:id/executions', (c) => {
    return c.json({ error: 'TODO' }, 501);
  });
