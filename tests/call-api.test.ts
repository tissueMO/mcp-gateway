import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callApi, type TargetsMap } from '../src/tools/call-api.js';
import { z } from 'zod/v4';

describe('任意API呼び出し', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const mockTargets: TargetsMap = {
    IFTTT: {
      baseUrl: 'https://maker.ifttt.com',
      routes: [{ method: 'POST', path: '/trigger' }],
    },
    HomeServer: {
      baseUrl: 'https://homeserver.example.com',
      routes: [
        { method: 'GET', path: '/busy/turn' },
        { method: 'GET', path: '/status' },
        { method: 'POST', path: '/api/form-endpoint' },
      ],
      defaultHeaders: {
        'X-Server-Secret': 'secret-123',
      },
    },
  };

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('想定外の通信')));
  });

  /**
   * テスト用の接続先でツールを実行します。
   */
  async function call(args: unknown) {
    const data = await callApi.create(mockTargets).execute(args);
    return z
      .object({ status: z.number(), headers: z.record(z.string(), z.string()), data: z.unknown() })
      .parse(data);
  }

  it('HomeServerへのクエリー付きパス (/busy/turn?id=101) を正しく実行する', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: vi.fn().mockResolvedValueOnce(JSON.stringify({ success: true, busy: true })),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await call({
      target: 'HomeServer',
      path: '/busy/turn?id=101',
      method: 'GET',
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'https://homeserver.example.com/busy/turn?id=101',
      expect.objectContaining({
        method: 'GET',
        headers: {
          'x-server-secret': 'secret-123',
        },
      }),
    );

    expect(result).toEqual({
      status: 200,
      headers: expect.objectContaining({ 'content-type': 'application/json' }),
      data: { success: true, busy: true },
    });
  });

  it('大文字小文字を区別せずにターゲット（例: homeserver）を解決できる', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: vi.fn().mockResolvedValueOnce('OK'),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await call({
      target: 'homeserver',
      path: '/status',
      method: 'GET',
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'https://homeserver.example.com/status',
      expect.anything(),
    );

    expect(result.data).toBe('OK');
  });

  it('未定義のターゲットへの呼び出しはエラーを返す', async () => {
    await expect(
      call({
        target: 'unknown-target',
        method: 'GET',
      }),
    ).rejects.toThrow();
  });

  it('許可されていないHTTPメソッドが指定された場合はエラーを返す (IFTTT への GET など)', async () => {
    await expect(
      call({
        target: 'IFTTT',
        path: '/trigger/event/with/key/xxx',
        method: 'GET',
      }),
    ).rejects.toThrow();
  });

  it('登録済みターゲット名を入力候補として公開する', () => {
    const schema = z.toJSONSchema(callApi.create(mockTargets).inputSchema);

    expect(schema.properties?.target).toMatchObject({ enum: ['IFTTT', 'HomeServer'] });
  });

  it('formData パラメーターを指定した場合、application/x-www-form-urlencoded で送信される', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: vi.fn().mockResolvedValueOnce('{"success":true}'),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await call({
      target: 'HomeServer',
      path: '/api/form-endpoint',
      method: 'POST',
      formData: {
        partnerId: '123',
        status: 'approved',
      },
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'https://homeserver.example.com/api/form-endpoint',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'content-type': 'application/x-www-form-urlencoded',
        }),
        body: 'partnerId=123&status=approved',
      }),
    );

    expect(result.status).toBe(200);
  });

  it('Content-Type に application/x-www-form-urlencoded が指定され body に JSON 文字列が渡された場合、自動で URL エンコード形式に変換される', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: vi.fn().mockResolvedValueOnce('{"success":true}'),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await call({
      target: 'HomeServer',
      path: '/api/form-endpoint',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: JSON.stringify({ partnerId: '456', mode: 'sync' }),
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'https://homeserver.example.com/api/form-endpoint',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'content-type': 'application/x-www-form-urlencoded',
        }),
        body: 'partnerId=456&mode=sync',
      }),
    );

    expect(result.status).toBe(200);
  });
});

describe('任意パスを許可した接続先', () => {
  const targets = {
    IFTTT: { baseUrl: 'https://hooks.example', routes: '*' },
    Karakeep: {
      baseUrl: 'https://bookmarks.example',
      routes: '*',
      allowedHeaders: ['authorization'],
    },
    HomeServer: {
      baseUrl: 'https://proxy.example',
      routes: [{ method: 'POST', path: '/report/api/partner-invoices' }],
    },
  };

  afterEach(() => vi.unstubAllGlobals());

  it.each(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])(
    'スキル指定の %s と相対パスを登録先に転送する',
    async (method) => {
      const send = vi.fn().mockResolvedValueOnce(Response.json({ ok: true }));
      vi.stubGlobal('fetch', send);

      await callApi.create(targets).execute({
        target: 'Karakeep',
        path: '/api/v1/bookmarks/a',
        method,
        headers: { Authorization: 'Bearer dummy' },
      });

      expect(send).toHaveBeenCalledWith(
        'https://bookmarks.example/api/v1/bookmarks/a',
        expect.objectContaining({
          method,
          redirect: 'error',
          headers: { authorization: 'Bearer dummy' },
        }),
      );
    },
  );

  it('IFTTTのイベント名をスキルから指定できる', async () => {
    const send = vi.fn().mockResolvedValueOnce(new Response('OK'));
    vi.stubGlobal('fetch', send);
    await callApi
      .create(targets)
      .execute({ target: 'IFTTT', method: 'POST', path: '/trigger/test/with/key/dummy' });
    expect(send).toHaveBeenCalledWith(
      'https://hooks.example/trigger/test/with/key/dummy',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('任意パスでも接続先やヘッダーの制限を維持し、別の接続先の許可範囲を広げない', async () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    const tool = callApi.create(targets);
    for (const args of [
      { path: '//elsewhere.example/path' },
      { path: 'https://elsewhere.example/path' },
      { path: '/../path' },
      { headers: { Host: 'other.example' } },
      { headers: { Authorization: 'Bearer dummy' } },
      { target: 'HomeServer', path: '/report/api/partner-invoices', method: 'GET' },
      { target: 'HomeServer', path: '/other' },
    ]) {
      await expect(
        tool.execute({ target: 'IFTTT', method: 'POST', path: '/test', ...args }),
      ).rejects.toThrow();
    }
    expect(send).not.toHaveBeenCalled();
  });
});
