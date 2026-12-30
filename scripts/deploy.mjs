import { execFileSync } from 'node:child_process';

const PARAMETERS = {
  UserPoolId: 'COGNITO_USER_POOL_ID',
  UserPoolDomain: 'COGNITO_DOMAIN',
  GeminiCallbackUrl: 'GEMINI_CALLBACK_URL',
  ChatGptCallbackUrl: 'CHATGPT_CALLBACK_URL',
  TargetsParameterName: 'TARGETS_PARAMETER_NAME',
  PermissionsParameterName: 'PERMISSIONS_PARAMETER_NAME',
  ShoppingParameterName: 'SHOPPING_PARAMETER_NAME',
  DomainName: 'DOMAIN_NAME',
  HostedZoneId: 'HOSTED_ZONE_ID',
  CertificateArn: 'CERTIFICATE_ARN',
};

const overrides = Object.entries(PARAMETERS).map(
  ([parameter, name]) => parameter + '=' + process.env[name],
);

execFileSync(
  'sam',
  [
    'deploy',
    '--region',
    process.env.AWS_REGION,
    '--s3-bucket',
    process.env.SAM_S3_BUCKET,
    '--parameter-overrides',
    ...overrides,
  ],
  { stdio: 'inherit' },
);
