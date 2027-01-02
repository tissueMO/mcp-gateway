import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { handler } from '../src/index.js';

const EXPECTED_ICON_BASE64 = readFileSync(new URL('../assets/icon.png', import.meta.url), 'base64');

beforeEach(() => {
  vi.stubEnv('CHATGPT_CLIENT_ID', 'client');
  vi.stubEnv('GEMINI_CLIENT_ID', 'app');
});

afterEach(() => vi.unstubAllEnvs());

/**
 * 初期化要求を含むHTTPイベントを送信します。
 */
function request(
  method: string,
  rawPath: string,
  claims?: Record<string, string>,
  scopes: string[] = [],
) {
  return handler({
    rawPath,
    headers: { authorization: 'Bearer dummy' },
    requestContext: { http: { method }, authorizer: { jwt: { claims, scopes } } },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
}

it('プリフライトでPOSTを許可する', async () => {
  const response = await request('OPTIONS', '/mcp');

  expect(response.statusCode).toBe(200);
  expect(response.headers['access-control-allow-origin']).toBe('*');
  expect(response.headers['access-control-allow-methods']).toContain('POST');
});

it.each(['/icon.png', '/favicon.ico'])('%s でPNG画像を返す', async (path) => {
  expect(await request('GET', path)).toMatchObject({
    statusCode: 200,
    headers: { 'content-type': 'image/png' },
    isBase64Encoded: true,
    body: EXPECTED_ICON_BASE64,
  });
});

it('認可サーバーの情報に外部設定を反映する', async () => {
  vi.stubEnv('COGNITO_USER_POOL_ID', 'pool');
  vi.stubEnv('AWS_REGION', 'ap-northeast-1');
  vi.stubEnv('COGNITO_DOMAIN', 'login.example');
  vi.stubEnv('CUSTOM_DOMAIN', 'agent.example');
  const response = await request('GET', '/.well-known/oauth-authorization-server');

  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body)).toMatchObject({
    issuer: 'https://agent.example',
    token_endpoint: 'https://login.example/oauth2/token',
  });
});

it('認証済みのPOST /mcp で初期化する', async () => {
  vi.stubEnv('CUSTOM_DOMAIN', 'mcp.example');
  const response = await request(
    'POST',
    '/mcp',
    {
      sub: 'user',
      client_id: 'client',
      token_use: 'access',
    },
    ['https://mcp.example/mcp/mcp.access'],
  );

  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body)).toMatchObject({
    jsonrpc: '2.0',
    id: 1,
    result: { serverInfo: { name: 'mcp-gateway' } },
  });
});

it('GET / で稼働状況を返す', async () => {
  const response = await request('GET', '/');

  expect(response).toMatchObject({
    statusCode: 200,
    headers: { 'content-type': 'application/json' },
  });

  expect(JSON.parse(response.body).status).toBe('ok');
});

it.each([
  ['POST', '/', 404],
  ['GET', '/mcp', 404],
  ['POST', '/mcp/', 404],
  ['POST', '/mcp', 401],
] as const)('%s %s では認証なしに初期化できない', async (method, path, status) => {
  expect((await request(method, path)).statusCode).toBe(status);
});

it('操作スコープだけのトークンではMCPに接続できない', async () => {
  vi.stubEnv('CUSTOM_DOMAIN', 'mcp.example');
  const claims = {
    sub: 'user',
    client_id: 'app',
    token_use: 'access',
  };
  const response = await request('POST', '/mcp', claims, ['https://mcp.example/mcp/mcp.read']);
  expect(response.statusCode).toBe(403);
});

it('検証済みスコープがないリクエストを拒否する', async () => {
  vi.stubEnv('CUSTOM_DOMAIN', 'mcp.example');
  const claims = {
    sub: 'user',
    client_id: 'app',
    token_use: 'access',
  };
  const reply = await handler({
    rawPath: '/mcp',
    requestContext: { http: { method: 'POST' }, authorizer: { jwt: { claims } } },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
  expect(reply.statusCode).toBe(403);
});

it.each(['client', 'app', 'other'])(
  '対象APIに発行されたトークンでも許可済みのクライアントだけを通す %s',
  async (clientId) => {
    vi.stubEnv('CUSTOM_DOMAIN', 'mcp.example');
    const aud = 'https://mcp.example/mcp';
    const claims = { sub: 'user', client_id: clientId, token_use: 'access', aud };
    const response = await request('POST', '/mcp', claims, [aud + '/mcp.access']);
    expect(response.statusCode).toBe(clientId === 'other' ? 403 : 200);
  },
);

it('別のリソースのスコープを共通権限として扱わない', async () => {
  vi.stubEnv('CUSTOM_DOMAIN', 'mcp.example');
  const claims = { sub: 'user', client_id: 'client', token_use: 'access' };
  const response = await request('POST', '/mcp', claims, ['https://mcp.example/mcp.access']);
  expect(response.statusCode).toBe(403);
});
