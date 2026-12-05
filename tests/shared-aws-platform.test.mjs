import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAwsModuleOptions } from '../src/Shared/Aws/AwsConfig.ts';
import { AwsServiceError, normalizeAwsError } from '../src/Shared/Aws/AwsServiceError.ts';

test('AWS production configuration rejects custom endpoints and accepts role-based configuration', () => {
  const value = validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1' });
  assert.equal(value.mode, 'aws');
  assert.equal(value.region, 'eu-central-1');
  assert.equal(value.maxAttempts, 3);
  assert.equal('endpoint' in value, false);
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', endpoint: 'http://localhost:4566' }),
    /AWS_CUSTOM_ENDPOINT_FORBIDDEN/);
});

test('LocalStack configuration is restricted to explicit local endpoints', () => {
  const value = validateAwsModuleOptions({ mode: 'localstack', region: 'us-east-1', endpoint: 'http://localhost:4566' });
  assert.equal(value.endpoint, 'http://localhost:4566');
  for (const endpoint of ['https://localhost:4566', 'http://example.com:4566', 'http://localhost:4567', 'http://user:pass@localhost:4566']) {
    assert.throws(() => validateAwsModuleOptions({ mode: 'localstack', region: 'us-east-1', endpoint }));
  }
});

test('AWS configuration enforces bounded retry and timeout values', () => {
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', maxAttempts: 0 }));
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', requestTimeoutMs: 30001 }));
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'invalid-region' }));
});

test('AWS errors are normalized without exposing provider messages', () => {
  const error = normalizeAwsError({ name: 'AccessDeniedException', message: 'sensitive provider detail', $metadata: { httpStatusCode: 403 } });
  assert.ok(error instanceof AwsServiceError);
  assert.equal(error.kind, 'ACCESS_DENIED');
  assert.equal(error.retryable, false);
  assert.equal(error.message, 'AWS_OPERATION_FAILED');
  assert.equal(error.code, 'AccessDeniedException');
});

test('AWS transient and throttling failures are retryable while validation failures are not', () => {
  assert.equal(normalizeAwsError({ name: 'ThrottlingException', $metadata: { httpStatusCode: 429 } }).retryable, true);
  assert.equal(normalizeAwsError({ name: 'ServiceUnavailable', $metadata: { httpStatusCode: 503 } }).kind, 'TRANSIENT');
  assert.equal(normalizeAwsError({ name: 'ValidationException', $metadata: { httpStatusCode: 400 } }).retryable, false);
});
