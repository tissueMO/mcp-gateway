import { z } from 'zod/v4';
import type { Identity } from './settings.js';
import { availableTools } from './tools/index.js';
import { ToolError } from './tools/tool.js';

export const PROTOCOL_VERSION = '2024-11-05';
export const SERVER = { name: 'mcp-gateway', version: '1.0.0', iconUrl: '/icon.png' };

const REQUEST = z.object({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z.object({ name: z.string().optional(), arguments: z.unknown().optional() }).optional(),
});

/**
 * 公開用のスキーマを生成します。
 */
export async function listTools(identity: Identity) {
  const tools = await availableTools(identity);

  return {
    tools: tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema: z.toJSONSchema(inputSchema, { io: 'input', target: 'draft-7' }),
    })),
  };
}

/**
 * 許可されたツールの実行と監査を行います。
 */
export async function callTool(
  identity: Identity,
  requestId: string,
  name: string,
  input: unknown,
  auditLog = console.log,
) {
  // 実行権限の確認
  const start = Date.now();
  const [tool] = await availableTools(identity, name);

  // ツールの実行と監査
  let result = 'denied';
  try {
    if (!tool) {
      throw new ToolError('利用できないツールです。', true);
    }

    const data = await tool.execute(input);
    result = 'success';
    return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
  } catch (error) {
    if (error instanceof ToolError && error.invalidInput) {
      throw error;
    }

    result = 'error';
    const text = error instanceof ToolError ? error.message : '接続先の呼び出しに失敗しました。';
    return { isError: true, content: [{ type: 'text' as const, text }] };
  } finally {
    const audit = {
      requestId,
      userId: identity.sub,
      tool: tool?.name ?? null,
      result,
      durationMs: Date.now() - start,
    };
    auditLog(audit);
  }
}

/**
 * HTTPで受け取ったJSON-RPCリクエストを処理します。
 */
export async function handleMcpRequest(identity: Identity, requestId: string, body: unknown) {
  // JSON-RPCの形式とリクエストID
  const request = REQUEST.safeParse(body);
  const envelope = { jsonrpc: '2.0', id: request.data?.id ?? null };
  if (!request.success) {
    return { ...envelope, error: { code: -32600, message: 'Invalid Request' } };
  }

  // メソッドごとの応答
  const { method, params } = request.data;
  switch (method) {
    case 'initialize':
      return {
        ...envelope,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER,
        },
      };

    case 'ping':
    case 'notifications/initialized':
      return { ...envelope, result: {} };

    case 'tools/list':
    case 'tools/call':
      try {
        const { name = '', arguments: input = {} } = params ?? {};
        const result =
          method === 'tools/list'
            ? await listTools(identity)
            : await callTool(identity, requestId, name, input);

        return { ...envelope, result };
      } catch (error) {
        if (error instanceof ToolError) {
          return {
            ...envelope,
            error: { code: -32602, message: '利用できないツールまたは不正な入力です。' },
          };
        }

        return { ...envelope, error: { code: -32603, message: 'Internal error' } };
      }

    default:
      return { ...envelope, error: { code: -32601, message: 'Method not found' } };
  }
}
