import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SSMClient, type GetParameterCommand } from '@aws-sdk/client-ssm';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { handler } from '../src/index.js';

const TOOLS = ['shopping_list_items', 'shopping_add_item', 'shopping_complete_items'];
const CLAIMS = { sub: 'user', client_id: 'app', token_use: 'access' };
const ITEM = { id: 'a', text: '牛乳' };
const API = 'https://shop.example/list/api/integrations/v1/items';
const fetchMock = vi.fn<typeof fetch>();
let settings: Record<string, unknown>;

beforeEach(() => {
  vi.stubEnv('TARGETS_PARAMETER_NAME', '/mock/http');
  vi.stubEnv('PERMISSIONS_PARAMETER_NAME', '/grants');
  vi.stubEnv('SHOPPING_PARAMETER_NAME', '/apps/list');

  settings = {
    '/grants': [
      { sub: 'user', clientId: 'app', tools: TOOLS },
      { sub: 'user', clientId: 'reader', tools: [TOOLS[0]] },
      { sub: 'user', clientId: 'generic', tools: ['call_api'] },
    ],
    '/apps/list': { baseUrl: 'https://shop.example/list/', token: 'private-key' },
    '/mock/http': {
      home: { baseUrl: 'https://home.example/app', routes: [{ method: 'GET', path: '/status' }] },
    },
  };

  vi.spyOn(SSMClient.prototype, 'send').mockImplementation(async (command) => {
    const name = (command as GetParameterCommand).input.Name ?? '';

    if (!Object.hasOwn(settings, name)) {
      throw new Error('unexpected parameter');
    }
    return { Parameter: { Type: 'SecureString', Value: JSON.stringify(settings[name]) } };
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

/**
 * 認証情報を付けてMCPリクエストを送信します。
 */
async function rpc(method: string, params = {}, claims = CLAIMS) {
  const response = await handler({
    requestContext: { requestId: 'req', http: { method: 'POST' }, authorizer: { jwt: { claims } } },
    rawPath: '/mcp',
    headers: { authorization: 'Bearer private-jwt' },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);

  return JSON.parse(response.body);
}

/**
 * 指定したクライアントでツールを呼び出します。
 */
function call(name: string, args: unknown, clientId = 'app') {
  return rpc('tools/call', { name, arguments: args }, { ...CLAIMS, client_id: clientId });
}

it('利用者とクライアントの両方で一覧と実行を制限する', async () => {
  for (const claims of [
    { ...CLAIMS, sub: 'other' },
    { ...CLAIMS, client_id: 'other' },
  ]) {
    expect((await rpc('tools/list', {}, claims)).result.tools).toEqual([]);
  }

  const reader = await rpc('tools/list', {}, { ...CLAIMS, client_id: 'reader' });

  expect(reader.result.tools.map((tool: { name: string }) => tool.name)).toEqual([TOOLS[0]]);
  expect((await call(TOOLS[1], { text: '牛乳' }, 'reader')).error).toBeDefined();
  expect((await call(TOOLS[2], { ids: ['a'] }, 'reader')).error).toBeDefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  [0, { url: 'secret' }],
  [1, { text: ' ' }],
  [1, ITEM],
  [1, { text: 1 }],
  [2, { ids: [] }],
  [2, { ids: [' '] }],
  [2, { ids: ['a', 'a'] }],
  [2, { ids: [1] }],
] as const)('不正な買い物入力を拒否 %i %j', async (i, args) => {
  expect((await call(TOOLS[i], args)).error).toBeDefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  [
    0,
    {},
    {
      items: [
        { ...ITEM, checked: false },
        { id: 'b', text: '卵', checked: true },
      ],
    },
  ],
  [0, {}, { items: [] }],
  [1, { text: '牛乳' }, { item: ITEM }],
  [2, { ids: ['a', 'b'] }, { updatedCount: 1 }],
  [2, { ids: ['a'] }, { updatedCount: 0 }],
  [2, { ids: ['a'] }, { updatedCount: 1 }],
] as const)('買い物操作 %i が実際の結果 %j %j を返す', async (i, args, result) => {
  fetchMock.mockResolvedValueOnce(Response.json(result));

  const reply = await call(TOOLS[i], args);

  expect(JSON.parse(reply.result.content[0].text)).toEqual(result);
  expect(fetchMock).toHaveBeenCalledWith(
    i === 2 ? API + '/complete' : API,
    expect.objectContaining({
      method: i === 0 ? 'GET' : 'POST',
      redirect: 'error',
      signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ authorization: 'Bearer private-key' }),
      body: i === 0 ? undefined : JSON.stringify(args),
    }),
  );
});

it.each([400, 401, 500, 200, 0])('追加の失敗時に再送せず生の応答を隠す %i', async (status) => {
  if (status) {
    fetchMock.mockResolvedValueOnce(Response.json({ secret: 'private-key' }, { status }));
  } else {
    fetchMock.mockRejectedValueOnce(new DOMException('private-key', 'TimeoutError'));
  }

  const reply = await call(TOOLS[1], { text: '牛乳' });

  expect(reply.result.isError).toBe(true);
  if (!status || status === 200 || status === 500) {
    expect(reply.result.content[0].text).toContain('一覧');
  }
  expect(JSON.stringify(reply)).not.toContain('private-key');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('許可済みの汎用APIを呼び出す', async () => {
  const list = await rpc('tools/list', {}, { ...CLAIMS, client_id: 'generic' });

  expect(list.result.tools[0].inputSchema.properties.target.enum).toEqual(['home']);
  fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));

  const reply = await call(
    'call_api',
    { target: 'home', method: 'GET', path: '/status?id=private' },
    'generic',
  );

  expect(JSON.parse(reply.result.content[0].text).data).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenCalledWith(
    'https://home.example/app/status?id=private',
    expect.objectContaining({ redirect: 'error' }),
  );

  expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('private');
});

it('許可範囲外の汎用APIは呼び出さない', async () => {
  const args = { target: 'home', method: 'GET', path: '/status' };
  for (const override of [
    { target: 'unconfigured' },
    { target: 'shopping' },
    { method: 'POST' },
    { path: '/other' },
    { path: '/../status' },
    { path: '//other' },
    { path: '/%2e%2e/status' },
    { headers: { Authorization: 'override' } },
    { headers: { 'X-HTTP-Method-Override': 'POST' } },
  ]) {
    const reply = await call('call_api', { ...args, ...override }, 'generic');

    expect(reply.error || reply.result.isError).toBeTruthy();
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it('監査ログには識別子、ツール名、結果、所要時間だけを残す', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ item: ITEM }));
  await call(TOOLS[1], { text: '牛乳' });
  expect(vi.mocked(console.log).mock.calls).toEqual([
    [
      {
        requestId: 'req',
        userId: 'user',
        tool: TOOLS[1],
        result: 'success',
        durationMs: expect.any(Number),
      },
    ],
  ]);
});

it('委任した操作がない利用者には一覧も実行も許可しない', async () => {
  settings['/grants'] = [{ sub: 'user', clientId: 'app', tools: [] }];

  expect((await rpc('tools/list')).result.tools).toEqual([]);
  expect((await call(TOOLS[1], { text: '牛乳' })).error).toBeDefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('接続先の件数にかかわらず権限に従ってツールを一覧に載せる', async () => {
  settings['/mock/http'] = {};

  const reply = await rpc('tools/list', {}, { ...CLAIMS, client_id: 'generic' });

  expect(reply.result.tools).toMatchObject([{ name: 'call_api' }]);
});

it.each(['tools/list', 'tools/call'])(
  'SSMの取得障害を %s の内部エラーとして返す',
  async (method) => {
    vi.mocked(SSMClient.prototype.send).mockRejectedValueOnce(new Error('private'));
    const reply = await rpc(method, { name: 'shopping_list_items', arguments: {} });

    expect(reply.error).toMatchObject({ code: -32603 });
    expect(JSON.stringify(reply)).not.toContain('private');
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it.each([0, 2])('不正な応答とタイムアウトを成功扱いしない %i', async (i) => {
  const args = i === 0 ? {} : { ids: ['a'] };
  const data = i === 0 ? { items: [{ id: 'a', secret: 'private' }] } : { updatedCount: 2 };
  fetchMock
    .mockResolvedValueOnce(Response.json(data))
    .mockRejectedValueOnce(new DOMException('private', 'TimeoutError'));
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await call(TOOLS[i], args);

    expect(reply.result.isError).toBe(true);
    expect(JSON.stringify(reply)).not.toContain('private');
  }
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  [400, 'INVALID_INPUT'],
  [401, 'UNAUTHORIZED'],
  [500, 'UPSTREAM_ERROR'],
  [500, 'NOT_CONFIGURED'],
] as const)('買い物APIのエラーを識別する %i %s', async (status, code) => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: { code } }, { status }));

  const reply = await call(TOOLS[0], {});

  expect(reply.result.isError).toBe(true);
  expect(reply.result.content[0].text).toContain(code);
});

it('未認証のツール呼び出しを拒否する', async () => {
  for (const claims of [
    undefined,
    { ...CLAIMS, token_use: 'id' },
    { ...CLAIMS, sub: '' },
    { ...CLAIMS, client_id: '' },
  ]) {
    const reply = await handler({
      rawPath: '/mcp',
      requestContext: { http: { method: 'POST' }, authorizer: { jwt: { claims } } },
      body: JSON.stringify({ method: 'tools/call', params: { name: TOOLS[0], arguments: {} } }),
    } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
    expect(reply).toMatchObject({ statusCode: 401 });
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it('汎用APIのエラー本文と認証ヘッダーを開示しない', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response('private', { status: 500, headers: { 'set-cookie': 'private' } }),
  );

  const reply = await call(
    'call_api',
    { target: 'home', method: 'GET', path: '/status' },
    'generic',
  );

  expect(JSON.stringify(reply)).not.toContain('private');
  expect(reply.result.isError).toBe(true);
});

it.each([ITEM, { ...ITEM, checked: 'false' }])(
  '一覧で仮チェック状態が欠落または型違いなら拒否する %j',
  async (item) => {
    fetchMock.mockResolvedValueOnce(Response.json({ items: [item] }));

    const reply = await call('shopping_list_items', {});

    expect(reply.result.isError).toBe(true);
  },
);

it.each([
  ['UPSTREAM_ERROR', '一覧'],
  ['NOT_CONFIGURED', 'NOT_CONFIGURED'],
])('商品追加時の HTTP 500 をエラーコードで区別する %s', async (code, expected) => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: { code } }, { status: 500 }));

  const reply = await call('shopping_add_item', { text: '牛乳' });

  expect(reply.result.isError).toBe(true);
  expect(reply.result.content[0].text).toContain(expected);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('許可したツールをそれぞれ1件ずつ公開する', async () => {
  settings['/grants'] = [{ sub: 'user', clientId: 'app', tools: [...TOOLS, 'call_api'] }];

  const reply = await rpc('tools/list');
  const names = reply.result.tools.map((tool: { name: string }) => tool.name);

  expect(names.sort()).toEqual([...TOOLS, 'call_api'].sort());
});
