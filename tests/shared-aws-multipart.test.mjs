import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { AwsS3MultipartService } from '../src/Shared/Aws/AwsS3MultipartService.ts';

const bucket = 'o-api-multipart-test-bucket';
const key = 'tenants/opaque-tenant-id/archive.bin';
const bytes = Buffer.alloc(5 * 1024 * 1024, 23);
const checksum = createHash('sha256').update(bytes).digest('base64');
const input = (overrides = {}) => ({
  bucket, key,
  body: (async function* () { yield bytes.subarray(0, 1024 * 1024); yield bytes.subarray(1024 * 1024); })(),
  contentType: 'application/octet-stream',
  expectedLength: bytes.byteLength,
  checksumSha256: checksum,
  idempotencyKey: 'upload-operation-0001',
  partSizeBytes: 5 * 1024 * 1024,
  ...overrides,
});
const missing = () => Object.assign(new Error('missing'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });

test('multipart upload streams bounded parts, verifies digest and completes once', async () => {
  const commands = [];
  const client = { send: async command => {
    commands.push(command.constructor.name);
    switch (command.constructor.name) {
      case 'HeadObjectCommand': throw missing();
      case 'CreateMultipartUploadCommand': return { UploadId: 'upload-1' };
      case 'UploadPartCommand': return { ETag: '"part-1"' };
      case 'CompleteMultipartUploadCommand': return { VersionId: 'version-1', ETag: '"complete"' };
      default: throw new Error('unexpected command: ' + command.constructor.name);
    }
  } };
  const result = await new AwsS3MultipartService(client).upload(input());
  assert.equal(result.versionId, 'version-1');
  assert.equal(result.idempotent, false);
  assert.equal(result.checksumSha256, checksum);
  assert.deepEqual(commands, ['HeadObjectCommand', 'CreateMultipartUploadCommand', 'UploadPartCommand', 'CompleteMultipartUploadCommand']);
});

test('multipart upload aborts when the streamed bytes do not match the trusted digest', async () => {
  const commands = [];
  const client = { send: async command => {
    commands.push(command.constructor.name);
    if (command.constructor.name === 'HeadObjectCommand') throw missing();
    if (command.constructor.name === 'CreateMultipartUploadCommand') return { UploadId: 'upload-2' };
    if (command.constructor.name === 'UploadPartCommand') return { ETag: '"part-1"' };
    if (command.constructor.name === 'AbortMultipartUploadCommand') return {};
    throw new Error('unexpected command: ' + command.constructor.name);
  } };
  await assert.rejects(new AwsS3MultipartService(client).upload(input({ checksumSha256: Buffer.alloc(32).toString('base64') })),
    error => error?.message === 'AWS_S3_MULTIPART_CHECKSUM_MISMATCH');
  assert.ok(commands.includes('AbortMultipartUploadCommand'));
  assert.ok(!commands.includes('CompleteMultipartUploadCommand'));
});

test('multipart upload reconciles an existing object only when length, digest and operation id all match', async () => {
  const client = { send: async command => {
    if (command.constructor.name === 'HeadObjectCommand') return {
      ContentLength: bytes.byteLength,
      ContentType: 'application/octet-stream',
      Metadata: { 'o-api-sha256': checksum, 'o-api-idempotency-key': 'upload-operation-0001' },
      VersionId: 'version-existing', ETag: '"existing"',
    };
    throw new Error('upload must not start for an already completed operation');
  } };
  const result = await new AwsS3MultipartService(client).upload(input());
  assert.equal(result.idempotent, true);
  assert.equal(result.versionId, 'version-existing');
});

test('multipart upload rejects an existing object with a different operation identity', async () => {
  const client = { send: async command => {
    if (command.constructor.name === 'HeadObjectCommand') return {
      ContentLength: bytes.byteLength, Metadata: { 'o-api-sha256': checksum, 'o-api-idempotency-key': 'different-operation' },
    };
    throw new Error('upload must not start on conflict');
  } };
  await assert.rejects(new AwsS3MultipartService(client).upload(input()), error => error?.code === 'AWS_S3_MULTIPART_CONFLICT');
});

test('multipart upload rejects invalid stream bounds and caller-controlled unsafe identity', async () => {
  const service = new AwsS3MultipartService({ send: async () => { throw new Error('must not send'); } });
  await assert.rejects(service.upload(input({ expectedLength: 0 })), /AWS_S3_MULTIPART_LENGTH_INVALID/);
  await assert.rejects(service.upload(input({ idempotencyKey: '../../tenant' })), /AWS_S3_MULTIPART_IDEMPOTENCY_KEY_INVALID/);
});

test('multipart upload reconciles an ambiguous completion through exact metadata and length', async () => {
  let heads = 0;
  const client = { send: async command => {
    switch (command.constructor.name) {
      case 'HeadObjectCommand':
        heads += 1;
        if (heads === 1) throw missing();
        return {
          ContentLength: bytes.byteLength,
          ContentType: 'application/octet-stream',
          Metadata: { 'o-api-sha256': checksum, 'o-api-idempotency-key': 'upload-operation-0001' },
          VersionId: 'version-after-timeout', ETag: '"reconciled"',
        };
      case 'CreateMultipartUploadCommand': return { UploadId: 'upload-ambiguous' };
      case 'UploadPartCommand': return { ETag: '"part-1"' };
      case 'CompleteMultipartUploadCommand': throw Object.assign(new Error('socket closed after server commit'), { name: 'TimeoutError' });
      default: throw new Error('unexpected command: ' + command.constructor.name);
    }
  } };
  const result = await new AwsS3MultipartService(client).upload(input());
  assert.equal(heads, 2);
  assert.equal(result.idempotent, true);
  assert.equal(result.versionId, 'version-after-timeout');
});

test('multipart upload treats an existing object with a different content type as a conflict', async () => {
  const client = { send: async command => {
    if (command.constructor.name === 'HeadObjectCommand') return {
      ContentLength: bytes.byteLength,
      ContentType: 'application/pdf',
      Metadata: { 'o-api-sha256': checksum, 'o-api-idempotency-key': 'upload-operation-0001' },
    };
    throw new Error('upload must not start on metadata conflict');
  } };
  await assert.rejects(new AwsS3MultipartService(client).upload(input()), error => error?.code === 'AWS_S3_MULTIPART_CONFLICT');
});

