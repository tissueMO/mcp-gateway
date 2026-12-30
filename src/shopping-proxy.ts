import type { APIGatewayProxyEventV2 } from 'aws-lambda';

const ITEMS = '/shopping-list/api/integrations/v1/items';
const ROUTES = new Set(['GET ' + ITEMS, 'POST ' + ITEMS, 'POST ' + ITEMS + '/complete']);

/**
 * 買い物リストの連携APIだけをVPC内のnginxに転送します。
 */
export async function handler(event: APIGatewayProxyEventV2) {
  const method = event.requestContext.http.method;
  if (!ROUTES.has(method + ' ' + event.rawPath)) {
    return error(404, 'NOT_FOUND');
  }

  // トークンの照合は買い物アプリが担当
  const authorization = event.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) {
    return error(401, 'UNAUTHORIZED');
  }

  // 転送先とヘッダーを限定し、書き込みの再送を禁止
  const body = event.isBase64Encoded
    ? Buffer.from(event.body ?? '', 'base64').toString()
    : event.body;
  try {
    const response = await fetch(process.env.SHOPPING_ORIGIN + event.rawPath, {
      method,
      headers: { authorization, 'content-type': 'application/json' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });

    // nginxのエラーページや内部ヘッダーは返さない
    if (!response.headers.get('content-type')?.startsWith('application/json')) {
      return error(502, 'UPSTREAM_ERROR');
    }

    return {
      statusCode: response.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: await response.text(),
    };
  } catch {
    return error(502, 'UPSTREAM_ERROR');
  }
}

/**
 * 連携APIの形式で固定のエラーを返します。
 */
function error(statusCode: number, code: string) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify({ error: { code } }),
  };
}
