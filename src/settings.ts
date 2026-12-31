import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { z } from 'zod/v4';

export interface Identity {
  sub: string;
  scopes: ReadonlySet<string>;
}

/**
 * Cognito のカスタムスコープとアクセストークンの対象を表す URL を返します。
 */
export function mcpResource(domain: string) {
  return 'https://' + domain + '/mcp';
}

const SSM = new SSMClient({});

export const BASE_URL = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = URL.parse(value);
  return !!url && !url.username && !url.password && !/[?#\\]/.test(value);
});

/**
 * 復号したSSMパラメーターの文字列を取得します。
 */
export async function readSetting(name: string, type: z.ZodType = z.string()): Promise<string> {
  const { Parameter } = await SSM.send(
    new GetParameterCommand({ Name: name, WithDecryption: true }),
  );

  return z.object({ Type: type, Value: z.string() }).parse(Parameter).Value;
}
