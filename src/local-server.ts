import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { callTool, listTools, SERVER } from './mcp-server.js';

const identity = {
  sub: process.env.LOCAL_SUB,
  scopes: new Set(process.env.LOCAL_SCOPES.split(/\s+/)),
};
const server = new Server(SERVER, { capabilities: { tools: {} } });

// 標準出力はMCP通信専用
server.setRequestHandler(ListToolsRequestSchema, () => listTools(identity));
server.setRequestHandler(CallToolRequestSchema, ({ params }, extra) =>
  callTool(identity, String(extra.requestId), params.name, params.arguments ?? {}, console.error),
);

await server.connect(new StdioServerTransport());
