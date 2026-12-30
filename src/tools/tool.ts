import { z } from 'zod/v4';

export interface ToolModule {
  load(): Promise<unknown>;
  create(setting: unknown): Tool;
}

export interface Tool {
  description: string;
  inputSchema: z.ZodObject;
  execute(input: unknown): Promise<unknown>;
}

/**
 * 入力を検証してから指定の処理を実行するツールを作成します。
 */
export function defineTool<T extends z.ZodObject>(
  description: string,
  inputSchema: T,
  run: (args: z.output<T>) => Promise<unknown>,
): Tool {
  return {
    description,
    inputSchema,

    /**
     * 検証済みの引数で操作します。
     */
    async execute(input) {
      const args = inputSchema.safeParse(input);
      if (!args.success) {
        throw new ToolError('入力が不正です。', true);
      }

      return run(args.data);
    },
  };
}

/**
 * 公開できるエラーを区別します。
 */
export class ToolError extends Error {
  /**
   * コンストラクター
   */
  constructor(
    message: string,
    readonly invalidInput = false,
  ) {
    super(message);
  }
}
