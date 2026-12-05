export type AwsRuntimeMode = 'aws' | 'localstack';

export interface AwsModuleOptions {
  mode: AwsRuntimeMode;
  region: string;
  endpoint?: string;
  maxAttempts?: number;
  requestTimeoutMs?: number;
}

const LOCALSTACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'localstack']);

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number, code: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new TypeError(code);
  return result;
}

export function validateAwsModuleOptions(input: AwsModuleOptions): Readonly<Required<Omit<AwsModuleOptions, 'endpoint'>> & Pick<AwsModuleOptions, 'endpoint'>> {
  if (!input || (input.mode !== 'aws' && input.mode !== 'localstack') ||
      typeof input.region !== 'string' || !/^[a-z]{2}(?:-gov)?-[a-z]+-\\d$/.test(input.region)) {
    throw new TypeError('AWS_CONFIGURATION_INVALID');
  }
  const maxAttempts = boundedInteger(input.maxAttempts, 3, 1, 5, 'AWS_MAX_ATTEMPTS_INVALID');
  const requestTimeoutMs = boundedInteger(input.requestTimeoutMs, 5000, 100, 30000, 'AWS_REQUEST_TIMEOUT_INVALID');
  if (input.mode === 'aws' && input.endpoint !== undefined) throw new TypeError('AWS_CUSTOM_ENDPOINT_FORBIDDEN');
  if (input.mode === 'localstack') {
    if (typeof input.endpoint !== 'string') throw new TypeError('AWS_LOCALSTACK_ENDPOINT_REQUIRED');
    let endpoint: URL;
    try { endpoint = new URL(input.endpoint); } catch { throw new TypeError('AWS_LOCALSTACK_ENDPOINT_INVALID'); }
    if (endpoint.protocol !== 'http:' || !LOCALSTACK_HOSTS.has(endpoint.hostname) ||
        endpoint.port !== '4566' || endpoint.username || endpoint.password ||
        endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
      throw new TypeError('AWS_LOCALSTACK_ENDPOINT_NOT_ALLOWED');
    }
  }
  return Object.freeze({
    mode: input.mode, region: input.region, maxAttempts, requestTimeoutMs,
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
  });
}
