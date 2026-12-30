import { z } from 'zod/v4';
import { BASE_URL, readSetting } from '../settings.js';
import { defineTool, ToolError, type ToolModule } from './tool.js';

const METHOD = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const STRINGS = z.record(z.string(), z.string());

const INPUT = z.strictObject({
  target: z.string().min(1),
  path: z.string().optional(),
  method: METHOD,
  headers: STRINGS.optional(),
  query: STRINGS.optional(),
  body: z.string().optional(),
  formData: z.record(z.string(), z.unknown()).optional(),
});

const ROUTE = z.strictObject({ method: METHOD, path: z.string().startsWith('/') });

const TARGET = z.object({
  baseUrl: BASE_URL,
  defaultHeaders: STRINGS.optional(),
  allowedHeaders: z.array(z.literal('authorization')).optional(),
  routes: z.union([z.literal('*'), z.array(ROUTE).min(1)]),
});

type Target = z.infer<typeof TARGET>;
export type TargetsMap = Record<string, Target>;
type Args = z.infer<typeof INPUT>;

export const callApi: ToolModule = { load, create };

/**
 * 汎用APIの接続先を取得します。
 */
async function load() {
  const value = await readSetting(process.env.TARGETS_PARAMETER_NAME);
  return JSON.parse(value);
}

/**
 * 許可された接続先を入力候補にした任意API呼び出しツールを作成します。
 */
function create(setting: unknown) {
  const targets = z.record(z.string(), TARGET).parse(setting);
  const target = z
    .string()
    .min(1)
    .meta({ enum: Object.keys(targets) });

  return defineTool(
    '任意API呼び出し。登録済みの接続先に許可されたHTTPリクエストを送ります。',
    INPUT.extend({ target }),
    (args) => call(targets, args),
  );
}

/**
 * 許可された接続先にリクエストを送り、公開可能な応答を返します。
 */
async function call(targets: TargetsMap, args: Args) {
  // 接続先と操作の確認
  const key = Object.keys(targets).find(
    (candidate) => candidate.toLowerCase() === args.target.toLowerCase(),
  );
  if (!key) {
    throw new ToolError('未定義の接続先です。');
  }

  const config = targets[key];
  const url = destination(config, args);

  // 接続先の固定ヘッダーを優先
  const headers = Object.fromEntries(new Headers(config.defaultHeaders));
  const allowedHeaders = new Set(['accept', 'content-type', ...(config.allowedHeaders ?? [])]);
  for (const [name, value] of Object.entries(args.headers ?? {})) {
    const header = name.toLowerCase();
    if (!allowedHeaders.has(header) || Object.hasOwn(headers, header)) {
      throw new ToolError('許可されていないヘッダーです。');
    }
    if (header === 'authorization' && !/^Bearer \S+$/i.test(value)) {
      throw new ToolError('Bearer トークンを指定してください。');
    }
    headers[header] = value;
  }

  // リダイレクト先への転送を禁止
  const body = requestBody(args, headers);
  const response = await fetch(url, {
    method: args.method,
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });

  // エラー本文や認証用の応答ヘッダーは公開しない
  if (response.status < 200 || response.status >= 300) {
    throw new ToolError('接続先がエラーを返しました。');
  }

  const text = await response.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // テキスト応答はそのまま返却
  }

  const contentType = response.headers.get('content-type');
  return {
    status: response.status,
    headers: contentType ? { 'content-type': contentType } : {},
    data,
  };
}

/**
 * フォームの値をURLエンコードします。
 */
function encodeForm(values: Record<string, unknown>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value != null) {
      params.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
  }
  return params.toString();
}

/**
 * 本文またはフォームを送信用に整えます。
 */
function requestBody(args: Args, headers: Record<string, string>) {
  if (args.method === 'GET') {
    return;
  }

  // フォームデータの送信
  if (args.formData) {
    headers['content-type'] ??= 'application/x-www-form-urlencoded';
    return encodeForm(args.formData);
  }

  // 文字列の送信
  if (args.body === undefined) {
    return;
  }
  headers['content-type'] ??= 'application/json';
  if (
    headers['content-type'].includes('application/x-www-form-urlencoded') &&
    args.body.trim().startsWith('{')
  ) {
    try {
      return encodeForm(JSON.parse(args.body));
    } catch {
      return args.body;
    }
  }
  return args.body;
}

/**
 * 設定したメソッドと相対パスの組だけを許可します。
 */
function destination(config: Target, args: Args) {
  // 相対パスと許可ルートの照合
  const path = args.path || '/';
  const relative = path.startsWith('/') ? path : '/' + path;
  const pathname = relative.split('?')[0];
  if (
    /[#\\\s\p{Cc}]/u.test(relative) ||
    /%|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(pathname) ||
    (config.routes !== '*' &&
      !config.routes.some((route) => route.method === args.method && route.path === pathname))
  ) {
    throw new ToolError('許可されていない操作です。');
  }

  // クエリーの追加
  const url = new URL(config.baseUrl.replace(/\/$/, '') + relative);
  for (const [key, value] of Object.entries(args.query ?? {})) {
    url.searchParams.append(key, value);
  }
  return url.href;
}
