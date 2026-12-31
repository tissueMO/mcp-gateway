import { z } from 'zod/v4';
import { BASE_URL, readSetting } from '../settings.js';
import { defineTool, ToolError, type ToolModule } from './tool.js';

const CONNECTION = z.strictObject({ baseUrl: BASE_URL, token: z.string().regex(/^\S+$/) });
type Connection = z.infer<typeof CONNECTION>;

const NAME = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((name) => name !== '*');
const MINUTE = z.iso
  .datetime({ local: true, precision: -1 })
  .refine((value) => value.length === 16);
const PERIOD = z
  .strictObject({ start: MINUTE, end: MINUTE })
  .refine(({ start, end }) => start <= end);

const JOB = z.strictObject({ target: NAME, cronExpression: z.string().max(200) });
const SPOT = z.strictObject({ target: NAME, start: MINUTE });
const SILENT = z
  .strictObject({
    target: z.union([NAME, z.literal('*')]),
    start: MINUTE,
    end: MINUTE,
  })
  .refine(({ start, end }) => start < end);

const SPOT_RESERVATION = SPOT.extend({ type: z.literal('spot') });
const SILENT_RESERVATION = SILENT.extend({ type: z.literal('silent') });
const LIST_RESPONSE = z.strictObject({
  targets: z.array(NAME),
  jobs: z.array(JOB),
  reservations: z.array(z.discriminatedUnion('type', [SPOT_RESERVATION, SILENT_RESERVATION])),
});
const TIMELINE_RESPONSE = z.strictObject({
  events: z
    .array(z.strictObject({ target: NAME, time: MINUTE, type: z.enum(['scheduled', 'spot']) }))
    .max(2000),
});

export const schedulerListSchedules = schedulerTool(
  '登録済みの実行先、定期実行、予約、抑制を一覧表示します。Webhook URLは返しません。',
  z.strictObject({}),
  (config) => request(config, 'schedules', LIST_RESPONSE),
);

export const schedulerGetTimeline = schedulerTool(
  '現在以降の指定期間の実行予定を取得します。JSTの分単位で開始・終了を指定し、31日以内の範囲を指定してください。実行はしません。',
  PERIOD,
  (config, args) => request(config, 'timeline', TIMELINE_RESPONSE, undefined, args),
);

export const schedulerCreateSpot = schedulerTool(
  '登録済みの実行先をJSTの将来日時に1回だけ実行する予約を追加します。指定する日時にはタイムゾーンや秒を付けません。',
  SPOT,
  (config, args) =>
    request(
      config,
      'spot',
      z
        .strictObject({ reservation: SPOT_RESERVATION })
        .refine(
          ({ reservation }) =>
            reservation.target === args.target && reservation.start === args.start,
        ),
      args,
    ),
);

export const schedulerCreateSilence = schedulerTool(
  '指定期間の定期実行を抑制します。target が * の場合は全ての定期実行を抑制します。臨時予約は抑制しません。開始・終了はJSTの分単位です。',
  SILENT,
  (config, args) =>
    request(
      config,
      'silent',
      z
        .strictObject({ reservation: SILENT_RESERVATION })
        .refine(
          ({ reservation }) =>
            reservation.target === args.target &&
            reservation.start === args.start &&
            reservation.end === args.end,
        ),
      args,
    ),
);

// 連携APIのエラー
const ERROR_STATUS = new Map([
  ['INVALID_INPUT', 400],
  ['UNAUTHORIZED', 401],
  ['CONFLICT', 409],
  ['UPSTREAM_ERROR', 500],
  ['NOT_CONFIGURED', 500],
]);
const ERROR_RESPONSE = z.object({ error: z.object({ code: z.string() }) });

/**
 * スケジューラー専用の接続設定と操作を組み合わせます。
 */
function schedulerTool<T extends z.ZodObject>(
  description: string,
  input: T,
  run: (config: Connection, args: z.output<T>) => Promise<unknown>,
): ToolModule {
  return {
    load,
    /**
     * 検証した接続設定でツールを作成します。
     */
    create(setting) {
      const config = CONNECTION.parse(setting);
      return defineTool(description, input, (args) => run(config, args));
    },
  };
}

/**
 * 専用APIに一度だけリクエストし、検証済みの応答のみを返します。
 */
async function request(
  config: Connection,
  path: 'schedules' | 'timeline' | 'spot' | 'silent',
  schema: z.ZodType,
  body?: object,
  query?: Record<string, string>,
) {
  const url = new URL(config.baseUrl.replace(/\/$/, '') + '/api/integrations/v1/' + path);
  for (const [key, value] of Object.entries(query ?? {})) {
    url.searchParams.set(key, value);
  }

  try {
    const response = await fetch(url.toString(), {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + config.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });

    const data = await response.json();
    if (response.status === 200) {
      return schema.parse(data);
    }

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

  if (body) {
    throw new ToolError('登録結果が不明です。再登録する前に一覧を確認してください。');
  }
  throw new ToolError('スケジューラーの取得に失敗しました。');
}

/**
 * スケジューラー専用の認証情報を取得します。
 */
async function load() {
  const token = await readSetting(process.env.SCHEDULER_PARAMETER_NAME, z.literal('SecureString'));
  return { baseUrl: process.env.SCHEDULER_BASE_URL, token };
}
