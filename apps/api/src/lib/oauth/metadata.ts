import { OAUTH_SCOPES_SUPPORTED } from '@hoko/schemas';
import { oauthEndpointUrl, oauthIssuer } from '../public-urls';

export function authorizationServerMetadata() {
  return {
    issuer: oauthIssuer(),
    authorization_endpoint: oauthEndpointUrl('authorize'),
    token_endpoint: oauthEndpointUrl('token'),
    registration_endpoint: oauthEndpointUrl('register'),
    revocation_endpoint: oauthEndpointUrl('revoke'),
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [...OAUTH_SCOPES_SUPPORTED],
  };
}
