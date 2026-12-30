const { DOMAIN_NAME, MCP_ACCESS_TOKEN } = process.env;

/**
 * 認証済みのエンドポイントを検証し、応答本文は表示しません。
 */
async function request(id, method, params = {}) {
  const response = await fetch('https://' + DOMAIN_NAME + '/mcp', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + MCP_ACCESS_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new Error(method + ' HTTP ' + response.status);
  }
  const reply = await response.json();
  if (reply.id !== id || !reply.result || reply.result.isError) {
    throw new Error(method + ' に失敗しました。');
  }
  console.log(method + ' OK');
  return reply.result;
}

await request(1, 'initialize', {
  protocolVersion: '2024-11-05',
  clientInfo: { name: 'mcp-gateway-verifier', version: '1.0.0' },
  capabilities: {},
});
const { tools } = await request(2, 'tools/list');
console.log(tools.map(({ name }) => name));
if (process.argv[2]) {
  await request(3, 'tools/call', {
    name: 'call_api',
    arguments: { target: process.argv[2], path: process.argv[3], method: 'GET' },
  });
}
