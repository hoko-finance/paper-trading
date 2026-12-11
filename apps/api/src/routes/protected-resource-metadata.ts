import { apiKeyScope } from '@hoko/schemas';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { mcpResourceUrl, oauthIssuer } from '../lib/public-urls';

export function protectedResourceMetadata() {
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [oauthIssuer()],
    scopes_supported: [...apiKeyScope.options],
    bearer_methods_supported: ['header'],
    resource_name: 'Hoko',
  };
}

export const wellKnownCors = cors({
  origin: '*',
  allowMethods: ['GET', 'HEAD', 'OPTIONS'],
  maxAge: 86_400,
});

const CACHE = 'public, max-age=300';

export const protectedResourceMetadataRoutes = new Hono()
  .use('*', wellKnownCors)
  .get('/', (c) => {
    c.header('Cache-Control', CACHE);
    return c.json(protectedResourceMetadata(), 200);
  })
  .get('/mcp', (c) => {
    c.header('Cache-Control', CACHE);
    return c.json(protectedResourceMetadata(), 200);
  })
  .get('/api/mcp', (c) => {
    c.header('Cache-Control', CACHE);
    return c.json(protectedResourceMetadata(), 200);
  });
