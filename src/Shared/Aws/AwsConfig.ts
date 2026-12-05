export type AwsRuntimeMode = 'aws' | 'localstack';
export interface AwsModuleOptions {
  mode: AwsRuntimeMode;
  region: string;
  endpoint?: string;
  /** Fixed role assumed only for host-verified tenant contexts. */
  tenantRoleArn?: string;
  /** Dedicated private bucket used by the tenant-scoped storage factory. */
  tenantBucketName?: string;
  maxAttempts?: number;
  requestTimeoutMs?: number;
  /** Destructive S3 operations are disabled unless a deployment explicitly opts in. */
  allowDestructiveS3Operations?: boolean;
}
const LOCALSTACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'localstack']);
function boundedInteger(value: number | undefined, fallback: number, min: number, max: number, code: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new TypeError(code);
  return result;
}
export function validateAwsModuleOptions(input: AwsModuleOptions): Readonly<Required<Omit<AwsModuleOptions, 'endpoint' | 'tenantRoleArn' | 'tenantBucketName'>> & Pick<AwsModuleOptions, 'endpoint' | 'tenantRoleArn' | 'tenantBucketName'>> {
  if (!input || (input.mode !== 'aws' && input.mode !== 'localstack') ||
      typeof input.region !== 'string' || !/^[a-z]{2}(?:-[a-z0-9]+)+-[0-9]$/.test(input.region)) throw new TypeError('AWS_CONFIGURATION_INVALID');
  const maxAttempts = boundedInteger(input.maxAttempts, 3, 1, 5, 'AWS_MAX_ATTEMPTS_INVALID');
  const requestTimeoutMs = boundedInteger(input.requestTimeoutMs, 5000, 100, 30000, 'AWS_REQUEST_TIMEOUT_INVALID');
  if (input.mode === 'aws' && input.endpoint !== undefined) throw new TypeError('AWS_CUSTOM_ENDPOINT_FORBIDDEN');
  if (input.mode === 'localstack') {
    // LocalStack is an explicit development/test provider, never a production fallback.
    if (process.env.NODE_ENV === 'production') throw new TypeError('AWS_LOCALSTACK_PRODUCTION_FORBIDDEN');
    if (typeof input.endpoint !== 'string') throw new TypeError('AWS_LOCALSTACK_ENDPOINT_REQUIRED');
    let endpoint: URL;
    try { endpoint = new URL(input.endpoint); } catch { throw new TypeError('AWS_LOCALSTACK_ENDPOINT_INVALID'); }
    if (endpoint.protocol !== 'http:' || !LOCALSTACK_HOSTS.has(endpoint.hostname) || endpoint.port !== '4566' ||
        endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new TypeError('AWS_LOCALSTACK_ENDPOINT_NOT_ALLOWED');
  }
  if (input.tenantRoleArn !== undefined && (typeof input.tenantRoleArn !== 'string' || !/^arn:[a-z0-9-]+:iam::\\d{12}:role\\/[A-Za-z0-9+=,.@_-]+(?:\\/[A-Za-z0-9+=,.@_-]+)*$/.test(input.tenantRoleArn))) {
    throw new TypeError('AWS_TENANT_ROLE_ARN_INVALID');
  }
  if (input.tenantBucketName !== undefined && (
      typeof input.tenantBucketName !== 'string' ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(input.tenantBucketName) ||
      input.tenantBucketName.includes('..') || input.tenantBucketName.includes('.-') ||
      input.tenantBucketName.includes('-.') || /^[0-9]{1,3}([.][0-9]{1,3}){3}$/.test(input.tenantBucketName)
  )) throw new TypeError('AWS_TENANT_BUCKET_INVALID');
  if (input.tenantBucketName && !input.tenantRoleArn) throw new TypeError('AWS_TENANT_BUCKET_REQUIRES_ROLE');
  if (input.tenantRoleArn && !input.tenantBucketName) throw new TypeError('AWS_TENANT_ROLE_REQUIRES_BUCKET');
  if (input.tenantBucketName && input.mode !== 'aws') throw new TypeError('AWS_TENANT_BUCKET_AWS_MODE_REQUIRED');
  if (input.allowDestructiveS3Operations !== undefined && typeof input.allowDestructiveS3Operations !== 'boolean') {
    throw new TypeError('AWS_DESTRUCTIVE_S3_OPTION_INVALID');
  }
  return Object.freeze({
    mode: input.mode, region: input.region, maxAttempts, requestTimeoutMs,
    allowDestructiveS3Operations: input.allowDestructiveS3Operations ?? false,
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
    ...(input.tenantRoleArn ? { tenantRoleArn: input.tenantRoleArn } : {}),
    ...(input.tenantBucketName ? { tenantBucketName: input.tenantBucketName } : {}),
  });
}
