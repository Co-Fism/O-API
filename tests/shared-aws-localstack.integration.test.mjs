import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CreateKeyCommand, ScheduleKeyDeletionCommand,
} from '@aws-sdk/client-kms';
import {
  CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, HeadObjectCommand, ListObjectVersionsCommand, PutBucketVersioningCommand, PutObjectCommand,
} from '@aws-sdk/client-s3';
import { createAwsClients, destroyAwsClients } from '../src/Shared/Aws/AwsClientFactory.ts';
import { AwsKmsService } from '../src/Shared/Aws/AwsKmsService.ts';
import { AwsS3Service } from '../src/Shared/Aws/AwsS3Service.ts';
import { AwsS3MultipartService } from '../src/Shared/Aws/AwsS3MultipartService.ts';
import { createHash } from 'node:crypto';
import { GetCallerIdentityCommand } from '@aws-sdk/client-sts';

const endpoint = process.env.AWS_LOCALSTACK_ENDPOINT;
const region = process.env.AWS_REGION ?? 'us-east-1';
assert.ok(endpoint, 'AWS_LOCALSTACK_ENDPOINT must point to the LocalStack test service');

test('LocalStack KMS and S3 integration: sign/verify, versioned object round-trip and safe delete denial', async () => {
  const clients = createAwsClients({ mode: 'localstack', region, endpoint, requestTimeoutMs: 10000 });
  const kms = new AwsKmsService(clients.kms, 10000);
  const s3 = new AwsS3Service(clients.s3, 10000);
  const stsIdentity = await clients.sts.send(new GetCallerIdentityCommand({}));
  assert.ok(stsIdentity.Account);
  assert.match(stsIdentity.Arn ?? '', /^arn:aws:iam::[0-9]{12}:/);
  const bucket = `o-api-aws-platform-${process.pid}-${Date.now()}`;
  let keyArn;
  let encryptionKeyArn;
  let rotatedKeyArn;
  let bucketCreated = false;
  try {
    const key = await clients.kms.send(new CreateKeyCommand({
      KeySpec: 'ECC_NIST_P256',
      KeyUsage: 'SIGN_VERIFY',
      Description: 'Ephemeral O-API LocalStack integration-test key',
    }));
    keyArn = key.KeyMetadata?.Arn;
    assert.ok(keyArn);
    const rotatedKey = await clients.kms.send(new CreateKeyCommand({
      KeySpec: 'ECC_NIST_P256', KeyUsage: 'SIGN_VERIFY',
      Description: 'Ephemeral O-API LocalStack rotated signing key',
    }));
    rotatedKeyArn = rotatedKey.KeyMetadata?.Arn;
    assert.ok(rotatedKeyArn);

    const encryptionKey = await clients.kms.send(new CreateKeyCommand({
      KeySpec: 'SYMMETRIC_DEFAULT',
      KeyUsage: 'ENCRYPT_DECRYPT',
      Description: 'Ephemeral O-API LocalStack data-encryption integration-test key',
    }));
    encryptionKeyArn = encryptionKey.KeyMetadata?.Arn;
    assert.ok(encryptionKeyArn);
    const encryptionContext = { tenantId: 'tenant-test', purpose: 'integration' };
    const plaintext = new TextEncoder().encode('sensitive-localstack-payload');
    const encrypted = await kms.encrypt({ keyId: encryptionKeyArn, plaintext, encryptionContext });
    const decrypted = await kms.decrypt({ keyId: encryptionKeyArn, ciphertext: encrypted.ciphertext, encryptionContext });
    assert.deepEqual(Buffer.from(decrypted.plaintext), Buffer.from(plaintext));
    decrypted.plaintext.fill(0);
    plaintext.fill(0);
    const dataKey = await kms.generateDataKey({ keyId: encryptionKeyArn, keySpec: 'AES_256', encryptionContext });
    assert.equal(dataKey.plaintext.byteLength, 32);
    dataKey.plaintext.fill(0);
    const wrappedDataKey = await kms.generateDataKeyWithoutPlaintext({ keyId: encryptionKeyArn, keySpec: 'AES_256', encryptionContext });
    assert.ok(wrappedDataKey.ciphertext.byteLength > 0);

    const digest = new Uint8Array(32).fill(7);
    const signed = await kms.sign({ keyId: keyArn, digest, signingAlgorithm: 'ECDSA_SHA_256' });
    assert.equal(await kms.verify({ keyId: keyArn, digest, signature: signed.signature, signingAlgorithm: 'ECDSA_SHA_256' }), true);
    const tamperedDigest = new Uint8Array(digest); tamperedDigest[0] ^= 0xff;
    assert.equal(await kms.verify({ keyId: keyArn, digest: tamperedDigest, signature: signed.signature, signingAlgorithm: 'ECDSA_SHA_256' }), false);
    const rotatedSignature = await kms.sign({ keyId: rotatedKeyArn, digest, signingAlgorithm: 'ECDSA_SHA_256' });
    assert.equal(await kms.verify({ keyId: rotatedKeyArn, digest, signature: rotatedSignature.signature, signingAlgorithm: 'ECDSA_SHA_256' }), true);
    assert.equal(await kms.verify({ keyId: keyArn, digest, signature: rotatedSignature.signature, signingAlgorithm: 'ECDSA_SHA_256' }), false);
    await assert.rejects(kms.sign({ keyId: keyArn, digest: new Uint8Array(31), signingAlgorithm: 'ECDSA_SHA_256' }), /AWS_KMS_SIGN_INPUT_INVALID/);
    const publicKey = await kms.getPublicKey(keyArn);
    assert.equal(publicKey.keyUsage, 'SIGN_VERIFY');
    assert.ok(publicKey.publicKey.byteLength > 0);
    const metadata = await kms.describeKey(keyArn);
    assert.equal(metadata.arn, keyArn);
    assert.equal(metadata.enabled, true);

    await clients.s3.send(new CreateBucketCommand({ Bucket: bucket, ObjectLockEnabledForBucket: true }));
    bucketCreated = true;
    await clients.s3.send(new PutBucketVersioningCommand({
      Bucket: bucket,
      VersioningConfiguration: { Status: 'Enabled' },
    }));
    const readiness = await s3.getBucketReadiness(bucket);
    assert.equal(readiness.versioningEnabled, true);
    assert.equal(readiness.objectLockEnabled, true);

    const body = new TextEncoder().encode('o-api-localstack-aws-platform');
    const stored = await s3.putObject({
      bucket, key: 'integration/round-trip.txt', body, contentType: 'text/plain',
      ifNoneMatch: '*',
    });
    assert.ok(stored.versionId);
    const loaded = await s3.getObject({ bucket, key: 'integration/round-trip.txt', versionId: stored.versionId, maxBytes: 1024 });
    assert.deepEqual(Buffer.from(loaded.body), Buffer.from(body));
    assert.equal(loaded.versionId, stored.versionId);
    assert.equal(loaded.checksumVerified, true);
    await assert.rejects(s3.getObject({ bucket, key: 'integration/round-trip.txt', versionId: stored.versionId, maxBytes: 1 }), /AWS_S3_OBJECT_TOO_LARGE/);
    const head = await s3.headObject({ bucket, key: 'integration/round-trip.txt', versionId: stored.versionId });
    assert.equal(head.versionId, stored.versionId);
    assert.equal(head.contentLength, body.byteLength);
    const versions = await s3.listObjectVersions({ bucket, prefix: 'integration/', maxKeys: 10 });
    assert.equal(versions.versions.length, 1);
    assert.equal(versions.versions[0].versionId, stored.versionId);
    const retainedUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const immutable = await s3.putObject({
      bucket, key: 'integration/immutable-checkpoint.json',
      body: new TextEncoder().encode('{"checkpoint":1}'), contentType: 'application/json',
      ifNoneMatch: '*', objectLockMode: 'GOVERNANCE', retainUntil: retainedUntil,
    });
    assert.ok(immutable.versionId);
    const retention = await s3.getRetention({ bucket, key: 'integration/immutable-checkpoint.json', versionId: immutable.versionId });
    assert.equal(retention.mode, 'GOVERNANCE');
    assert.ok(retention.retainUntil instanceof Date);
    assert.ok(retention.retainUntil.getTime() >= retainedUntil.getTime() - 1000);
    const repeated = await s3.putObject({
      bucket, key: 'integration/round-trip.txt', body, contentType: 'text/plain', ifNoneMatch: '*',
    });
    assert.equal(repeated.versionId, stored.versionId);
    await assert.rejects(s3.putObject({
      bucket, key: 'integration/round-trip.txt', body: new TextEncoder().encode('different-payload'),
      contentType: 'text/plain', ifNoneMatch: '*',
    }), error => error?.code === 'AWS_S3_CONDITIONAL_WRITE_CONFLICT');

    const multipartBody = Buffer.alloc(5 * 1024 * 1024, 41);
    const multipartChecksum = createHash('sha256').update(multipartBody).digest('base64');
    const multipartService = new AwsS3MultipartService(clients.s3, 10000);
    const multipartInput = {
      bucket, key: 'integration/multipart.bin',
      body: (async function* () {
        yield multipartBody.subarray(0, 1024 * 1024);
        yield multipartBody.subarray(1024 * 1024, 4 * 1024 * 1024);
        yield multipartBody.subarray(4 * 1024 * 1024);
      })(),
      contentType: 'application/octet-stream',
      expectedLength: multipartBody.byteLength,
      checksumSha256: multipartChecksum,
      idempotencyKey: 'localstack-multipart-0001',
      partSizeBytes: 5 * 1024 * 1024,
    };
    const multipartStored = await multipartService.upload(multipartInput);
    assert.ok(multipartStored.versionId);
    const multipartHead = await clients.s3.send(new HeadObjectCommand({ Bucket: bucket, Key: 'integration/multipart.bin' }));
    assert.equal(multipartHead.ContentLength, multipartBody.byteLength);
    assert.equal(multipartHead.Metadata?.['o-api-sha256'], multipartChecksum);
    const multipartLoaded = await s3.getObject({ bucket, key: 'integration/multipart.bin', versionId: multipartStored.versionId, maxBytes: 6 * 1024 * 1024 });
    assert.equal(multipartLoaded.checksumVerified, true);
    assert.equal(multipartLoaded.checksumSha256, multipartChecksum);
    const multipartRepeated = await multipartService.upload({
      ...multipartInput,
      body: (async function* () { yield multipartBody; })(),
    });
    assert.equal(multipartRepeated.idempotent, true);
    assert.equal(multipartRepeated.versionId, multipartStored.versionId);
    multipartBody.fill(0);

    await assert.rejects(s3.deleteObject({ bucket, key: 'integration/round-trip.txt', versionId: stored.versionId }), error => error?.code === 'AWS_S3_DELETE_DISABLED');
  } finally {
    if (bucketCreated) {
      const versions = await clients.s3.send(new ListObjectVersionsCommand({ Bucket: bucket })).catch(() => null);
      for (const item of [...(versions?.Versions ?? []), ...(versions?.DeleteMarkers ?? [])]) {
        if (item.Key && item.VersionId) {
          await clients.s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: item.Key, VersionId: item.VersionId, BypassGovernanceRetention: true })).catch(() => undefined);
        }
      }
    }
    await clients.s3.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => undefined);
    if (rotatedKeyArn) {
      await clients.kms.send(new ScheduleKeyDeletionCommand({ KeyId: rotatedKeyArn, PendingWindowInDays: 7 })).catch(() => undefined);
    }
    if (keyArn) {
      await clients.kms.send(new ScheduleKeyDeletionCommand({ KeyId: keyArn, PendingWindowInDays: 7 })).catch(() => undefined);
    }
    if (encryptionKeyArn) {
      await clients.kms.send(new ScheduleKeyDeletionCommand({ KeyId: encryptionKeyArn, PendingWindowInDays: 7 })).catch(() => undefined);
    }
    destroyAwsClients(clients);
  }
});
