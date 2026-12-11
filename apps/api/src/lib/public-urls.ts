import { env } from './env';

export type PublicUrlConfig = {
  web: string;
  mcp: string;
};

export function buildPublicUrls({ web, mcp }: PublicUrlConfig) {
  const host = mcp || web;
  const prefix = mcp ? '' : '/api';
  const resource = `${host}${prefix}/mcp`;
  return {
    issuer: host,
    mcpResource: resource,
    protectedResourceMetadata: `${host}/.well-known/oauth-protected-resource${prefix}/mcp`,
    oauthEndpoint: (name: OAuthEndpointName) =>
      `${host}${prefix}/oauth/${name}`,
    consent: (requestId: string) =>
      `${web}/oauth/consent?req=${encodeURIComponent(requestId)}`,
  };
}

export type OAuthEndpointName = 'authorize' | 'token' | 'register' | 'revoke';

const DEV_WEB_ORIGIN = 'http://localhost:5173';

function urls() {
  return buildPublicUrls({
    web: publicOrigin(),
    mcp: env.PUBLIC_MCP_ORIGIN,
  });
}

export function publicOrigin(): string {
  return env.PUBLIC_WEB_ORIGIN || DEV_WEB_ORIGIN;
}

export function oauthIssuer(): string {
  return urls().issuer;
}

export function mcpResourceUrl(): string {
  return urls().mcpResource;
}

export function protectedResourceMetadataUrl(): string {
  return urls().protectedResourceMetadata;
}

export function oauthEndpointUrl(name: OAuthEndpointName): string {
  return urls().oauthEndpoint(name);
}

export function oauthConsentUrl(requestId: string): string {
  return urls().consent(requestId);
}
