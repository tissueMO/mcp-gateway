import { mcpResource } from './settings.js';
import { supportedScopes } from './tools/index.js';
import { json } from './http.js';

/**
 * 公開URLとCognitoの設定からOAuthメタデータを作成します。
 */
export function handleDiscoveryRequest(
  path: string,
  env: {
    CUSTOM_DOMAIN: string;
    COGNITO_DOMAIN?: string;
    COGNITO_USER_POOL_ID?: string;
    AWS_REGION?: string;
  },
) {
  // 公開対象のパス
  const endpoint = path.match(/^\/(?:mcp\/)?\.well-known\/([^/]+)(?:\/mcp)?$/)?.[1];
  if (
    !endpoint ||
    !['oauth-protected-resource', 'oauth-authorization-server', 'openid-configuration'].includes(
      endpoint,
    )
  ) {
    return json({ error: 'Not Found' }, 404);
  }

  // 配備先の設定
  const { CUSTOM_DOMAIN, COGNITO_DOMAIN, COGNITO_USER_POOL_ID, AWS_REGION } = env;

  // 保護リソース
  const issuer = 'https://' + CUSTOM_DOMAIN;
  const resource = mcpResource(CUSTOM_DOMAIN);
  const scopes = ['openid', 'email', 'profile', ...supportedScopes(resource)];

  if (endpoint === 'oauth-protected-resource') {
    return json({
      resource: path.endsWith('/mcp') ? resource : issuer,
      authorization_servers: [issuer],
      scopes_supported: scopes,
      bearer_methods_supported: ['header'],
    });
  }

  // 認可サーバー
  const auth = 'https://' + COGNITO_DOMAIN + '/oauth2';
  const pool = 'https://cognito-idp.' + AWS_REGION + '.amazonaws.com/' + COGNITO_USER_POOL_ID;

  return json({
    issuer,
    authorization_endpoint: auth + '/authorize',
    token_endpoint: auth + '/token',
    userinfo_endpoint: auth + '/userInfo',
    jwks_uri: pool + '/.well-known/jwks.json',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: scopes,
    logo_uri: issuer + '/icon.png',
    op_logo_uri: issuer + '/icon.png',
  });
}
