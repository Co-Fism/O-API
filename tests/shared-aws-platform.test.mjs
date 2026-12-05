import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAwsModuleOptions } from '../src/Shared/Aws/AwsConfig.ts';
import { AwsServiceError, normalizeAwsError } from '../src/Shared/Aws/AwsServiceError.ts';
import { executeAwsRequest } from '../src/Shared/Aws/AwsRequestExecutor.ts';
import { createHash } from 'node:crypto';
import { AwsS3Service } from '../src/Shared/Aws/AwsS3Service.ts';
import { AwsKmsService } from '../src/Shared/Aws/AwsKmsService.ts';
import { AwsS3MultipartService } from '../src/Shared/Aws/AwsS3MultipartService.ts';
import { AwsModule } from '../src/Shared/Aws/Aws.module.ts';
import { AwsTenantObjectStorageFactory } from '../src/Shared/Aws/AwsTenantObjectStorageFactory.ts';
import { AWS_CLIENTS, AWS_KMS_CLIENT, AWS_S3_CLIENT, AWS_STS_CLIENT, AWS_TENANT_CREDENTIAL_PROVIDER } from '../src/Shared/Aws/Aws.tokens.ts';

test('AWS production configuration rejects custom endpoints and accepts role-based configuration', () => {
  const value = validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1' });
  assert.equal(value.mode, 'aws');
  assert.equal(value.region, 'eu-central-1');
  assert.equal(value.maxAttempts, 3);
  assert.equal(value.allowDestructiveS3Operations, false);
  assert.equal('endpoint' in value, false);
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', endpoint: 'http://localhost:4566' }), /AWS_CUSTOM_ENDPOINT_FORBIDDEN/);
});

test('tenant STS role configuration accepts only a fixed IAM role ARN', () => {
  const roleArn = 'arn:aws:iam::123456789012:role/OApiTenantObjectAccess';
  const value = validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', tenantRoleArn: roleArn, tenantBucketName: 'o-api-tenant-data-bucket' });
  assert.equal(value.tenantRoleArn, roleArn);
  for (const invalid of [
    'arn:aws:iam::123456789012:role/*',
    'arn:aws:iam::123456789012:user/not-a-role',
    'arn:aws:iam::12345678901:role/short-account',
    'arn:aws:iam::123456789012:role/role with spaces',
  ]) {
    assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', tenantRoleArn: invalid }), /AWS_TENANT_ROLE_ARN_INVALID/);
  }
});

test('tenant storage bucket configuration requires a fixed tenant role and valid private bucket name', () => {
  const roleArn = 'arn:aws:iam::123456789012:role/OApiTenantObjectAccess';
  const value = validateAwsModuleOptions({
    mode: 'aws', region: 'eu-central-1', tenantRoleArn: roleArn, tenantBucketName: 'o-api-tenant-data-bucket',
  });
  assert.equal(value.tenantRoleArn, roleArn);
  assert.equal(value.tenantBucketName, 'o-api-tenant-data-bucket');
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', tenantBucketName: 'o-api-tenant-data-bucket' }), /AWS_TENANT_BUCKET_REQUIRES_ROLE/);
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', tenantRoleArn: roleArn }), /AWS_TENANT_ROLE_REQUIRES_BUCKET/);
  assert.throws(() => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', tenantRoleArn: roleArn, tenantBucketName: '127.0.0.1' }), /AWS_TENANT_BUCKET_INVALID/);
  assert.throws(() => validateAwsModuleOptions({ mode: 'localstack', region: 'us-east-1', endpoint: 'http://localhost:4566', tenantRoleArn: roleArn, tenantBucketName: 'o-api-tenant-data-bucket' }), /AWS_TENANT_BUCKET_AWS_MODE_REQUIRED/);
});

test('shared AWS facades do not expose raw SDK clients as runtime object properties', () => {
  const kms = new AwsKmsService({ send: async () => ({}) });
  const s3 = new AwsS3Service({ send: async () => ({}) });
  const multipart = new AwsS3MultipartService({ send: async () => ({}) });
  for (const facade of [kms, s3, multipart]) {
    assert.equal(Object.hasOwn(facade, 'client'), false);
    assert.equal('client' in facade, false);
  }
});

test('AWS module owns STS clients and exposes tenant facades only when fixed role and bucket are configured', () => {
  const tenantConfig = {
    mode: 'aws', region: 'eu-central-1',
    tenantRoleArn: 'arn:aws:iam::123456789012:role/OApiTenantObjectAccess',
    tenantBucketName: 'o-api-tenant-data-bucket',
  };
  assert.throws(() => AwsModule.register(tenantConfig), /AWS_TENANT_IDENTITY_RESOLVER_REQUIRED/);
  const dynamic = AwsModule.register({
    mode: 'aws',
    region: 'eu-central-1',
    tenantRoleArn: 'arn:aws:iam::123456789012:role/OApiTenantObjectAccess',
    tenantBucketName: 'o-api-tenant-data-bucket',
  }, () => ({ source: 'verified-auth-context', tenantId: 'tnt_abcdefgh12345678' }));
  assert.ok(dynamic.providers.some(provider => provider.provide === AWS_TENANT_CREDENTIAL_PROVIDER));
  assert.ok(dynamic.providers.some(provider => provider.provide === AwsTenantObjectStorageFactory));
  assert.equal(dynamic.exports.includes(AWS_TENANT_CREDENTIAL_PROVIDER), false);
  assert.ok(dynamic.exports.includes(AwsTenantObjectStorageFactory));
  assert.equal(dynamic.exports.includes(AWS_STS_CLIENT), false);
  assert.equal(dynamic.exports.includes(AWS_CLIENTS), false);
  for (const token of [AWS_KMS_CLIENT, AWS_S3_CLIENT, AWS_STS_CLIENT]) {
    dynamic.providers.find(provider => provider.provide === token)?.useValue?.destroy();
  }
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

test('S3 conditional write reconciles an ambiguous network failure by checksum and size', async () => {
  const body = Buffer.from('durable-object');
  const checksum = createHash('sha256').update(body).digest('base64');
  let stored = false;
  const client = {
    send: async command => {
      if (command.constructor.name === 'PutObjectCommand') {
        assert.equal(command.input.ChecksumSHA256, checksum);
        stored = true;
        throw { name: 'NetworkingError' };
      }
      if (command.constructor.name === 'HeadObjectCommand' && stored) {
        return { ChecksumSHA256: checksum, ContentLength: body.byteLength, ContentType: 'application/octet-stream', VersionId: 'version-1', ETag: 'etag-1' };
      }
      throw { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } };
    },
  };
  const service = new AwsS3Service(client);
  const result = await service.putObject({
    bucket: 'tenant-data-bucket', key: 'tenant-a/durable.bin', body, contentType: 'application/octet-stream', ifNoneMatch: '*',
  });
  assert.equal(result.versionId, 'version-1');
  assert.equal(result.checksumSha256, checksum);
});

test('S3 conditional write rejects a pre-existing object with different content', async () => {
  const requested = Buffer.from('new-content');
  const existing = Buffer.from('old-content');
  const checksum = createHash('sha256').update(existing).digest('base64');
  const client = {
    send: async command => {
      if (command.constructor.name === 'PutObjectCommand') throw { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } };
      if (command.constructor.name === 'HeadObjectCommand') return { ChecksumSHA256: checksum, ContentLength: existing.byteLength };
      throw new Error('unexpected command');
    },
  };
  const service = new AwsS3Service(client);
  await assert.rejects(service.putObject({
    bucket: 'tenant-data-bucket', key: 'tenant-a/durable.bin', body: requested, contentType: 'application/octet-stream', ifNoneMatch: '*',
  }), error => error?.code === 'AWS_S3_CONDITIONAL_WRITE_CONFLICT');
});

test('S3 conditional write rejects matching bytes when existing Content-Type differs', async () => {
  const body = Buffer.from('same-content-different-metadata');
  const checksum = createHash('sha256').update(body).digest('base64');
  const client = {
    send: async command => {
      if (command.constructor.name === 'PutObjectCommand') throw { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } };
      if (command.constructor.name === 'HeadObjectCommand') {
        return { ChecksumSHA256: checksum, ContentLength: body.byteLength, ContentType: 'text/plain' };
      }
      throw new Error('unexpected command');
    },
  };
  const service = new AwsS3Service(client);
  await assert.rejects(service.putObject({
    bucket: 'tenant-data-bucket', key: 'tenant-a/durable.bin', body,
    contentType: 'application/octet-stream', ifNoneMatch: '*',
  }), error => error?.code === 'AWS_S3_CONDITIONAL_WRITE_CONFLICT');
});

test('S3 rejects a caller-provided checksum that does not match the object bytes', async () => {
  let sends = 0;
  const service = new AwsS3Service({ send: async () => { sends += 1; } });
  await assert.rejects(service.putObject({
    bucket: 'tenant-data-bucket', key: 'tenant-a/durable.bin', body: Buffer.from('actual'),
    contentType: 'application/octet-stream', checksumSha256: Buffer.alloc(32).toString('base64'),
  }), /AWS_S3_CHECKSUM_INPUT_MISMATCH/);
  assert.equal(sends, 0);
});

test('S3 verifies a returned full-object checksum before exposing object bytes', async () => {
  const body = Buffer.from('trusted-body');
  const service = new AwsS3Service({
    send: async () => ({
      Body: (async function* () { yield body; })(),
      ChecksumSHA256: Buffer.alloc(32).toString('base64'),
      ChecksumType: 'FULL_OBJECT',
    }),
  });
  await assert.rejects(service.getObject({ bucket: 'tenant-data-bucket', key: 'tenant-a/object.bin' }), error => {
    assert.ok(error instanceof AwsServiceError);
    assert.equal(error.code, 'AWS_S3_CHECKSUM_MISMATCH');
    return true;
  });
});

test('S3 verifies the trusted whole-object digest stored by multipart uploads even when AWS checksum is composite', async () => {
  const body = Buffer.from('multipart-trusted-body');
  const checksum = createHash('sha256').update(body).digest('base64');
  const service = new AwsS3Service({
    send: async () => ({
      Body: (async function* () { yield body; })(),
      ChecksumSHA256: 'composite-checksum-not-used-for-whole-object-validation',
      ChecksumType: 'COMPOSITE',
      Metadata: { 'o-api-sha256': checksum },
    }),
  });
  const result = await service.getObject({ bucket: 'tenant-data-bucket', key: 'tenant-a/multipart.bin' });
  assert.equal(result.checksumVerified, true);
  assert.equal(result.checksumSha256, checksum);
  assert.deepEqual(Buffer.from(result.body), body);
});

test('S3 rejects a multipart object whose stored whole-object digest metadata does not match its bytes', async () => {
  const body = Buffer.from('multipart-body');
  const service = new AwsS3Service({
    send: async () => ({
      Body: (async function* () { yield body; })(),
      ChecksumType: 'COMPOSITE',
      Metadata: { 'o-api-sha256': Buffer.alloc(32).toString('base64') },
    }),
  });
  await assert.rejects(service.getObject({ bucket: 'tenant-data-bucket', key: 'tenant-a/multipart.bin' }), error => {
    assert.ok(error instanceof AwsServiceError);
    assert.equal(error.code, 'AWS_S3_CHECKSUM_MISMATCH');
    return true;
  });
});



test('LocalStack is rejected whenever the process is running in production', () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.throws(
      () => validateAwsModuleOptions({ mode: 'localstack', region: 'us-east-1', endpoint: 'http://localhost:4566' }),
      /AWS_LOCALSTACK_PRODUCTION_FORBIDDEN/,
    );
    // Production AWS remains valid and cannot inherit a LocalStack endpoint.
    const production = validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1' });
    assert.equal(production.mode, 'aws');
    assert.equal('endpoint' in production, false);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('LocalStack configuration never accepts production endpoint overrides', () => {
  const previous = process.env.NODE_ENV;
  delete process.env.NODE_ENV;
  try {
    assert.throws(
      () => validateAwsModuleOptions({ mode: 'localstack', region: 'us-east-1', endpoint: 'https://localhost:4566' }),
      /AWS_LOCALSTACK_ENDPOINT_NOT_ALLOWED/,
    );
    assert.throws(
      () => validateAwsModuleOptions({ mode: 'aws', region: 'eu-central-1', endpoint: 'http://localstack:4566' }),
      /AWS_CUSTOM_ENDPOINT_FORBIDDEN/,
    );
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('KMS verification treats only an invalid signature response as false and preserves operational errors', async () => {
  const keyId = 'arn:aws:kms:eu-central-1:123456789012:key/12345678-1234-1234-1234-123456789012';
  const digest = new Uint8Array(32).fill(9);
  const signature = new Uint8Array(64).fill(7);
  const invalidSignatureService = new AwsKmsService({
    send: async () => { throw { name: 'KMSInvalidSignatureException', $metadata: { httpStatusCode: 400 } }; },
  });
  assert.equal(await invalidSignatureService.verify({
    keyId, digest, signature, signingAlgorithm: 'ECDSA_SHA_256',
  }), false);

  const deniedService = new AwsKmsService({
    send: async () => { throw { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } }; },
  });
  await assert.rejects(deniedService.verify({
    keyId, digest, signature, signingAlgorithm: 'ECDSA_SHA_256',
  }), error => error?.code === 'AccessDeniedException' && error?.kind === 'ACCESS_DENIED');
});
