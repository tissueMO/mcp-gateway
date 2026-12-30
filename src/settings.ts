import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { z } from 'zod/v4';

export interface Identity {
  sub: string;
  clientId: string;
}

const SSM = new SSMClient({});

const GRANTS = z.array(
  z.strictObject({
    sub: z.string().min(1),
    clientId: z.string().min(1),
    tools: z.array(z.string()),
  }),
);

export const BASE_URL = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = URL.parse(value);
  return !!url && !url.username && !url.password && !/[?#\\]/.test(value);
});

/**
 * 利用者がクライアントに委任した操作を返します。
 */
export async function permissions(identity: Identity) {
  const settings = await readSetting(process.env.PERMISSIONS_PARAMETER_NAME);
  const grants = GRANTS.parse(settings);

  // 利用者とクライアントの組に一致する権限
  const grant = grants.find(
    ({ sub, clientId }) => sub === identity.sub && clientId === identity.clientId,
  );

  return new Set(grant?.tools);
}

/**
 * SSMパラメーターを復号し、JSONとして読み取ります。
 */
export async function readSetting(name: string, type: z.ZodType = z.string()): Promise<unknown> {
  const { Parameter } = await SSM.send(
    new GetParameterCommand({ Name: name, WithDecryption: true }),
  );

  const { Value } = z.object({ Type: type, Value: z.string() }).parse(Parameter);
  return JSON.parse(Value);
}
