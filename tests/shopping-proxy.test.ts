import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { handler } from '../src/shopping-proxy.js';

const ITEMS = '/shopping-list/api/integrations/v1/items';
const ORIGIN = 'http://home.test';
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv('SHOPPING_ORIGIN', ORIGIN);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

/**
 * HTTP APIのイベントを作成します。
 */
function event(method: string, rawPath: string, body?: string) {
  return {
    rawPath,
    rawQueryString: '',
    body,
    headers: {
      authorization: 'Bearer dummy',
      'content-type': 'application/json',
      cookie: 'private',
      host: 'proxy.example',
    },
    requestContext: { http: { method } },
  } as unknown as APIGatewayProxyEventV2;
}

it.each([
  ['GET', ITEMS, undefined, { items: [] }],
  ['POST', ITEMS, '{"text":"牛乳"}', { item: { id: 'a', text: '牛乳' } }],
  ['POST', ITEMS + '/complete', '{"ids":["a"]}', { updatedCount: 1 }],
] as const)('%s %s だけを固定のオリジンに転送する', async (method, path, body, result) => {
  fetchMock.mockResolvedValueOnce(Response.json(result));
  const response = await handler(event(method, path, body));
  expect(fetchMock).toHaveBeenCalledWith(
    ORIGIN + path,
    expect.objectContaining({
      method,
      body,
      redirect: 'error',
      headers: { authorization: 'Bearer dummy', 'content-type': 'application/json' },
    }),
  );
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body)).toEqual(result);
});

it('認証情報がないときは転送しない', async () => {
  const request = event('GET', ITEMS);
  delete request.headers.authorization;
  expect((await handler(request)).statusCode).toBe(401);
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  ['GET', ITEMS + '/complete'],
  ['POST', '/'],
  ['DELETE', ITEMS],
])('対象外の %s %s を転送しない', async (method, path) => {
  expect((await handler(event(method, path))).statusCode).toBe(404);
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  [401, 'UNAUTHORIZED'],
  [400, 'INVALID_INPUT'],
  [500, 'NOT_CONFIGURED'],
  [500, 'UPSTREAM_ERROR'],
] as const)('APIのエラー %i %s を転送する', async (status, code) => {
  const error = { error: { code } };
  fetchMock.mockResolvedValueOnce(Response.json(error, { status }));
  const response = await handler(event('GET', ITEMS));
  expect(response.statusCode).toBe(status);
  expect(JSON.parse(response.body)).toEqual(error);
});

it('追加が失敗しても再送せず内部情報を返さない', async () => {
  fetchMock.mockRejectedValueOnce(new Error('private'));
  const response = await handler(event('POST', ITEMS, '{"text":"牛乳"}'));
  expect(response.statusCode).toBe(502);
  expect(response.body).not.toContain('private');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
