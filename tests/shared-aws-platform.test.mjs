import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAwsModuleOptions } from '../src/Shared/Aws/AwsConfig.ts';
import { AwsServiceError, normalizeAwsError } from '../src/Shared/Aws/AwsServiceError.ts';
import { executeAwsRequest } from '../src/Shared/Aws/AwsRequestExecutor.ts';
import { AwsS3Service } from '../src/Shared/Aws/AwsS3Service.ts';

test('AWS production configuration rejects custom endpoints and accepts role-based configuration', () => {
  const value = validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1' });
  assert.equal(value.mode, 'aws');
  assert.equal(value.region, 'eu-central-1');
  assert.equal(value.maxAttempts, 3);
  assert.equal(value.allowDestructiveS3Operations, false);
  assert.equal('endpoint' in value, false);
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', endpoint: 'http://localhost:4566' }), /AWS_CUSTOM_ENDPOINT_FORBIDDEN/);
});

test('AWS partition region validation supports commercial, GovCloud and China partitions', () => {
  for (const region of ['eu-central-1', 'us-gov-west-1', 'cn-north-1', 'us-iso-east-1']) {
    assert.equal(validateAwsModuleOptions({ mode: 'aws', region }).region, region);
  }
});

test('LocalStack configuration is restricted to explicit local endpoints', () => {
  const value = validateAwsModuleOptions({ mode: 'localstack', region: 'us-east-1', endpoint: 'http://localhost:4566' });
  assert.equal(value.endpoint, 'http://localhost:4566');
  for (const endpoint of ['https://localhost:4566', 'http://example.com:4566', 'http://localhost:4567', 'http://user:pass@localhost:4566']) {
    assert.throws(() => validateAwsModuleOptions({ mode: 'localstack', region: 'us-east-1', endpoint }));
  }
});

test('AWS configuration enforces bounded retry, timeout and destructive-operation policy', () => {
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', maxAttempts: 0 }));
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', requestTimeoutMs: 30001 }));
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', allowDestructiveS3Operations: 'yes' }));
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

test('AWS request executor aborts timed-out SDK operations and returns sanitized transient errors', async () => {
  let aborted = false;
  await assert.rejects(executeAwsRequest(signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('transport detail')); }, { once: true });
  }), 100, 'AWS_TEST_TIMEOUT'), error => {
    assert.ok(error instanceof AwsServiceError);
    assert.equal(error.code, 'AWS_TEST_TIMEOUT');
    assert.equal(error.kind, 'TRANSIENT');
    assert.equal(error.message, 'AWS_OPERATION_FAILED');
    return true;
  });
  assert.equal(aborted, true);
});

test('S3 destructive operations are denied by default before any network request', async () => {
  let sends = 0;
  const client = { send: async () => { sends += 1; } };
  const service = new AwsS3Service(client);
  await assert.rejects(service.deleteObject({ bucket: 'tenant-data-bucket', key: 'tenant-a/object' }), error => {
    assert.ok(error instanceof AwsServiceError);
    assert.equal(error.code, 'AWS_S3_DELETE_DISABLED');
    assert.equal(error.kind, 'ACCESS_DENIED');
    return true;
  });
  assert.equal(sends, 0);
});

test('S3 bucket and object key validation rejects ambiguous or unsafe names', async () => {
  const client = { send: async () => ({}) };
  const service = new AwsS3Service(client);
  await assert.rejects(service.assertBucketExists('192.168.1.1'), /AWS_S3_BUCKET_INVALID/);
  await assert.rejects(service.headObject({ bucket: 'tenant-data-bucket', key: 'tenant-a/../secret' }), /AWS_S3_OBJECT_KEY_INVALID/);
  await assert.rejects(service.headObject({ bucket: 'tenant-data-bucket', key: 'tenant-a/hidden\u0000key' }), /AWS_S3_OBJECT_KEY_INVALID/);
});

test('S3 object streaming has an independent bounded deadline and aborts the body', async () => {
  let rejectPending;
  let destroyed = false;
  const body = {
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise((_, reject) => { rejectPending = reject; }),
        return: async () => ({ done: true }),
      };
    },
    destroy(error) { destroyed = true; rejectPending?.(error); },
  };
  const client = { send: async () => ({ Body: body }) };
  const service = new AwsS3Service(client, 100);
  await assert.rejects(service.getObject({ bucket: 'tenant-data-bucket', key: 'tenant-a/slow.bin', maxBytes: 1024 }), error => {
    assert.ok(error instanceof AwsServiceError);
    assert.equal(error.code, 'AWS_S3_STREAM_TIMEOUT');
    assert.equal(error.retryable, true);
    return true;
  });
  assert.equal(destroyed, true);
});
