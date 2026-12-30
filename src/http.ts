export const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-session-id',
};

/**
 * CORSヘッダーを付けたJSON応答を返します。
 */
export function json(body: unknown, statusCode = 200, headers: Record<string, string> = {}) {
  return {
    statusCode,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}
