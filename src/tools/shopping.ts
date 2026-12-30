import { z } from 'zod/v4';
import { BASE_URL, readSetting } from '../settings.js';
import { defineTool, ToolError, type ToolModule } from './tool.js';

// 接続設定
const CONNECTION = z.strictObject({ baseUrl: BASE_URL, token: z.string().regex(/^\S+$/) });
type Connection = z.infer<typeof CONNECTION>;

// 商品と応答の形式
const ID = z.string().regex(/\S/);
const ITEM = z.strictObject({ id: ID, text: z.string().regex(/\S/) });

const LIST_RESPONSE = z.strictObject({ items: z.array(ITEM.extend({ checked: z.boolean() })) });
const ADD_RESPONSE = z.strictObject({ item: ITEM });

// 未購入商品の一覧取得
export const shoppingListItems = shoppingTool(
  '未購入の商品を一覧表示します。checked が true の商品は仮チェック済みで、購入は未確定です。',
  z.strictObject({}),
  (config) => request(config, 'list', LIST_RESPONSE),
);

// 商品の追加
export const shoppingAddItem = shoppingTool(
  '商品を1件追加します。',
  z.strictObject({ text: z.string().trim().min(1) }),
  (config, args) => request(config, 'add', ADD_RESPONSE, args),
);

// 指定した商品の購入確定
export const shoppingCompleteItems = shoppingTool(
  '指定した商品を購入済みにします。updatedCount は今回更新した件数です。',
  z.strictObject({
    ids: z
      .array(ID)
      .min(1)
      .refine((ids) => new Set(ids).size === ids.length),
  }),
  (config, args) => {
    const response = z.strictObject({ updatedCount: z.int().min(0).max(args.ids.length) });
    return request(config, 'complete', response, args);
  },
);

// 連携APIのエラー
const ERROR_STATUS = new Map([
  ['INVALID_INPUT', 400],
  ['UNAUTHORIZED', 401],
  ['UPSTREAM_ERROR', 500],
  ['NOT_CONFIGURED', 500],
]);
const ERROR_RESPONSE = z.object({ error: z.object({ code: z.string() }) });

/**
 * 買い物リストの接続設定と操作を組み合わせます。
 */
function shoppingTool<T extends z.ZodObject>(
  description: string,
  input: T,
  run: (config: Connection, args: z.output<T>) => Promise<unknown>,
): ToolModule {
  return {
    load,

    /**
     * 検証した接続先でツールを作成します。
     */
    create(setting) {
      const config = CONNECTION.parse(setting);
      return defineTool(description, input, (args) => run(config, args));
    },
  };
}

/**
 * 連携APIを一度だけ呼び出し、検証済みの応答を返します。
 */
async function request(
  config: Connection,
  operation: 'list' | 'add' | 'complete',
  schema: z.ZodType,
  body?: object,
) {
  // 操作ごとの送信先
  const { baseUrl, token } = config;
  const itemsUrl = baseUrl.replace(/\/$/, '') + '/api/integrations/v1/items';
  const url = operation === 'complete' ? itemsUrl + '/complete' : itemsUrl;

  // 専用トークンによる認証と応答の検証
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });

    const data = await response.json();
    if (response.status === 200) {
      return schema.parse(data);
    }

    // 設定不足と上流障害の判別
    const failure = ERROR_RESPONSE.parse(data);
    const code = failure.error.code;
    if (ERROR_STATUS.get(code) === response.status && code !== 'UPSTREAM_ERROR') {
      throw new ToolError(code);
    }
  } catch (error) {
    if (error instanceof ToolError) {
      throw error;
    }
  }

  // 追加結果が不明な場合の重複防止
  if (operation === 'add') {
    throw new ToolError('追加結果が不明です。再追加の前に一覧を確認してください。');
  }
  throw new ToolError('UPSTREAM_ERROR');
}

/**
 * 買い物リスト専用の認証情報を取得します。
 */
async function load() {
  const token = await readSetting(process.env.SHOPPING_PARAMETER_NAME, z.literal('SecureString'));
  return { baseUrl: process.env.SHOPPING_BASE_URL, token };
}
