import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SSMClient } from '@aws-sdk/client-ssm';
import { handleMcpRequest } from '../src/mcp-server.js';

const BASE_URL = 'https://scheduler.example/app/api/integrations/v1/';
const START = '2027-01-04T10:00';
const END = '2027-01-04T12:00';
const TARGET = '照明';
const SCOPE = ['scheduler.read', 'scheduler.spot', 'scheduler.silent'];
const LIST = 'scheduler_list_schedules';
const TIMELINE = 'scheduler_get_timeline';
const SPOT = 'scheduler_create_spot';
const SILENT = 'scheduler_create_silence';
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv('SCHEDULER_PARAMETER_NAME', '/test/scheduler/token');
  vi.stubEnv('SCHEDULER_BASE_URL', 'https://scheduler.example/app/');
  vi.spyOn(SSMClient.prototype, 'send').mockResolvedValue({
    Parameter: { Type: 'SecureString', Value: 'secret-test-token' },
  } as never);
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
 * 検証済みの操作権限でMCPリクエストを実行します。
 */
async function rpc(method: string, params = {}, scopes = SCOPE) {
  return handleMcpRequest({ sub: 'user', scopes: new Set(scopes) }, 'req', {
    id: 1,
    method,
    params,
  });
}

/**
 * 指定したツールを実行します。
 */
async function call(name: string, args: unknown, scopes = SCOPE) {
  return rpc('tools/call', { name, arguments: args }, scopes);
}

it.each([
  ['scheduler.read', [LIST, TIMELINE]],
  ['scheduler.spot', [SPOT]],
  ['scheduler.silent', [SILENT]],
] as const)('専用スコープ %s の対応ツールだけを公開する', async (scope, names) => {
  const reply = await rpc('tools/list', {}, [scope]);
  expect(reply).toMatchObject({ result: { tools: names.map((name) => ({ name })) } });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('読み取りや買い物権限のみでは予約・抑制を変更できない', async () => {
  for (const scopes of [['scheduler.read'], ['shopping.read'], ['api.call'], []]) {
    expect(await call(SPOT, { target: TARGET, start: START }, scopes)).toHaveProperty('error');
    expect(await call(SILENT, { target: '*', start: START, end: END }, scopes)).toHaveProperty(
      'error',
    );
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  [LIST, {}, 'schedules', { targets: [TARGET], jobs: [], reservations: [] }],
  [
    TIMELINE,
    { start: START, end: END },
    'timeline?start=2027-01-04T10%3A00&end=2027-01-04T12%3A00',
    { events: [{ target: TARGET, time: START, type: 'scheduled' }] },
  ],
  [
    SPOT,
    { target: TARGET, start: START },
    'spot',
    { reservation: { type: 'spot', target: TARGET, start: START } },
  ],
  [
    SILENT,
    { target: '*', start: START, end: END },
    'silent',
    { reservation: { type: 'silent', target: '*', start: START, end: END } },
  ],
] as const)('%s を固定の連携APIへ転送して応答を検証する', async (name, args, path, data) => {
  fetchMock.mockResolvedValueOnce(Response.json(data));
  const reply = await call(name, args);
  expect(reply).toHaveProperty('result.content');
  expect(
    JSON.parse((reply as { result: { content: { text: string }[] } }).result.content[0].text),
  ).toEqual(data);
  const write = name === SPOT || name === SILENT;
  expect(fetchMock).toHaveBeenCalledWith(
    BASE_URL + path,
    expect.objectContaining({
      method: write ? 'POST' : 'GET',
      redirect: 'error',
      headers: expect.objectContaining({ authorization: 'Bearer secret-test-token' }),
      body: write ? JSON.stringify(args) : undefined,
    }),
  );
});

it.each([
  [LIST, { path: '/api/schedules' }],
  [TIMELINE, { start: END, end: START }],
  [SPOT, { target: '*', start: START }],
  [SPOT, { target: TARGET, start: START, url: 'https://other.example' }],
  [SILENT, { target: TARGET, start: END, end: START }],
] as const)('%s の不正な入力では上流を呼ばない', async (name, args) => {
  expect(await call(name, args)).toHaveProperty('error');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('秘密を含む一覧応答と不一致の予約応答を返さず、変更を再送しない', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({
      targets: [{ name: TARGET, url: 'https://private.example/secret-test-token' }],
      jobs: [],
      reservations: [],
    }),
  );
  const list = await call(LIST, {});
  expect(list).toMatchObject({ result: { isError: true } });
  expect(JSON.stringify(list)).not.toContain('secret-test-token');
  fetchMock.mockResolvedValueOnce(
    Response.json({ reservation: { type: 'spot', target: 'other', start: START } }),
  );
  const result = await call(SPOT, { target: TARGET, start: START });
  expect(JSON.stringify(result)).toContain('再登録する前に一覧');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  [400, 'INVALID_INPUT'],
  [401, 'UNAUTHORIZED'],
  [409, 'CONFLICT'],
  [500, 'NOT_CONFIGURED'],
] as const)('連携エラー %s %s を固定コードとして扱う', async (status, code) => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: { code } }, { status }));
  const result = await call(SPOT, { target: TARGET, start: START });
  expect(result).toMatchObject({ result: { isError: true } });
  expect(JSON.stringify(result)).toContain(code);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  [500, { error: { code: 'UPSTREAM_ERROR' } }],
  [500, { error: { code: 'INVALID_INPUT' } }],
  [401, { error: { code: 'secret-test-token' } }],
] as const)('契約外または上流障害では書き込みを再送しない (%s)', async (status, data) => {
  fetchMock.mockResolvedValueOnce(Response.json(data, { status }));
  const result = await call(SPOT, { target: TARGET, start: START });
  expect(JSON.stringify(result)).toContain('再登録する前に一覧');
  expect(JSON.stringify(result)).not.toContain('secret-test-token');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
