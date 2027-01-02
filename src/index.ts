import { readFile } from 'node:fs/promises';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { z } from 'zod/v4';
import { handleDiscoveryRequest } from './discovery-handler.js';
import { CORS_HEADERS, json } from './http.js';
import { mcpResource } from './settings.js';
import { handleMcpRequest, PROTOCOL_VERSION, SERVER } from './mcp-server.js';

const ICON_PATH = new URL('../assets/icon.png', import.meta.url);

const ACCESS_TOKEN = z.object({
  token_use: z.literal('access'),
  sub: z.string().min(1),
  client_id: z.string().min(1),
});

/**
 * HTTPリクエストを公開情報と認証が必要なMCP処理に振り分けます。
 */
export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer) {
  // HTTPメソッドと公開範囲の判定
  const method = event.requestContext.http.method;
  const path = event.rawPath;

  if (method === 'OPTIONS') {
    return { statusCode: 200, headers: CORS_HEADERS, body: '' };
  }

  if (method === 'GET') {
    return publicResource(path);
  }

  if (method === 'POST' && path === '/mcp') {
    return mcp(event);
  }

  return json({ error: 'Not Found' }, 404);
}

/**
 * 稼働状況、アイコン、認証情報の取得先を公開します。
 */
async function publicResource(path: string) {
  if (path === '/') {
    return json({
      status: 'ok',
      name: SERVER.name,
      version: SERVER.version,
      protocol: 'mcp',
      endpoints: { mcp: '/mcp', discovery: '/.well-known/oauth-authorization-server' },
    });
  }

  if (path === SERVER.iconUrl || path === '/favicon.ico') {
    return {
      statusCode: 200,
      headers: {
        ...CORS_HEADERS,
        'content-type': 'image/png',
        'cache-control': 'public, max-age=86400',
      },
      isBase64Encoded: true,
      body: await readFile(ICON_PATH, 'base64'),
    };
  }

  return handleDiscoveryRequest(path, process.env);
}

/**
 * API Gateway が検証した利用者の権限でMCPリクエストを処理します。
 */
async function mcp(event: APIGatewayProxyEventV2WithJWTAuthorizer) {
  // アクセストークンの確認
  const claims = ACCESS_TOKEN.safeParse(event.requestContext.authorizer?.jwt?.claims);
  if (!claims.success) {
    return json({ error: 'Unauthorized' }, 401);
  }

  // aud が指定されたトークンでは API Gateway が client_id を検証しない
  const clients = [process.env.CHATGPT_CLIENT_ID, process.env.GEMINI_CLIENT_ID];
  if (!clients.includes(claims.data.client_id)) {
    return json({ error: 'Forbidden' }, 403);
  }

  // このゲートウェイに発行されたスコープだけを採用
  const prefix = mcpResource(process.env.CUSTOM_DOMAIN) + '/';
  const granted = event.requestContext.authorizer.jwt.scopes ?? [];
  const scopes = new Set(
    granted.filter((scope) => scope.startsWith(prefix)).map((scope) => scope.slice(prefix.length)),
  );

  if (!scopes.has('mcp.access')) {
    return json({ error: 'Forbidden' }, 403);
  }

  // JSON-RPC本文の復元
  let body: unknown;
  try {
    const raw = event.body ?? '';
    body = JSON.parse(event.isBase64Encoded ? Buffer.from(raw, 'base64').toString() : raw);
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }

  // 利用者と操作権限
  const identity = { sub: claims.data.sub, scopes };
  const reply = await handleMcpRequest(identity, event.requestContext.requestId, body);
  return json(reply, 200, { 'mcp-protocol-version': PROTOCOL_VERSION });
}
