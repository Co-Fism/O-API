import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CreateKeyCommand, ScheduleKeyDeletionCommand,
} from '@aws-sdk/client-kms';
import {
  CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, ListObjectVersionsCommand, PutBucketVersioningCommand,
} from '@aws-sdk/client-s3';
import { createAwsClients, destroyAwsClients } from '../src/Shared/Aws/AwsClientFactory.ts';
import { AwsKmsService } from '../src/Shared/Aws/AwsKmsService.ts';
import { AwsS3Service } from '../src/Shared/Aws/AwsS3Service.ts';

const endpoint = process.env.AWS_LOCALSTACK_ENDPOINT;
const region = process.env.AWS_REGION ?? 'us-east-1';
assert.ok(endpoint, 'AWS_LOCALSTACK_ENDPOINT must point to the LocalStack test service');

test('LocalStack KMS and S3 integration: sign/verify, versioned object round-trip and safe delete denial', async () => {
  const clients = createAwsClients({ mode: 'localstack', region, endpoint, requestTimeoutMs: 10000 });
  const kms = new AwsKmsService(clients.kms, 10000);
  const s3 = new AwsS3Service(clients.s3, 10000);
  const bucket = `o-api-aws-platform-${process.pid}-${Date.now()}`;
  let keyArn;
  let encryptionKeyArn;
  let objectCreated = false;
  try {
    const key = await clients.kms.send(new CreateKeyCommand({
      KeySpec: 'ECC_NIST_P256',
      KeyUsage: 'SIGN_VERIFY',
      Description: 'Ephemeral O-API LocalStack integration-test key',
    }));
    keyArn = key.KeyMetadata?.Arn;
    assert.ok(keyArn);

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
    const publicKey = await kms.getPublicKey(keyArn);
    assert.equal(publicKey.keyUsage, 'SIGN_VERIFY');
    assert.ok(publicKey.publicKey.byteLength > 0);
    const metadata = await kms.describeKey(keyArn);
    assert.equal(metadata.arn, keyArn);
    assert.equal(metadata.enabled, true);

    await clients.s3.send(new CreateBucketCommand({ Bucket: bucket }));
    await clients.s3.send(new PutBucketVersioningCommand({
      Bucket: bucket,
      VersioningConfiguration: { Status: 'Enabled' },
    }));
    const readiness = await s3.getBucketReadiness(bucket);
    assert.equal(readiness.versioningEnabled, true);

    const body = new TextEncoder().encode('o-api-localstack-aws-platform');
    const stored = await s3.putObject({
      bucket, key: 'integration/round-trip.txt', body, contentType: 'text/plain',
      ifNoneMatch: '*',
    });
    assert.ok(stored.versionId);
    objectCreated = true;
    const loaded = await s3.getObject({ bucket, key: 'integration/round-trip.txt', versionId: stored.versionId, maxBytes: 1024 });
    assert.deepEqual(Buffer.from(loaded.body), Buffer.from(body));
    assert.equal(loaded.versionId, stored.versionId);
    assert.equal(loaded.checksumVerified, true);
    const head = await s3.headObject({ bucket, key: 'integration/round-trip.txt', versionId: stored.versionId });
    assert.equal(head.versionId, stored.versionId);
    assert.equal(head.contentLength, body.byteLength);
    const versions = await s3.listObjectVersions({ bucket, prefix: 'integration/', maxKeys: 10 });
    assert.equal(versions.versions.length, 1);
    assert.equal(versions.versions[0].versionId, stored.versionId);
    const repeated = await s3.putObject({
      bucket, key: 'integration/round-trip.txt', body, contentType: 'text/plain', ifNoneMatch: '*',
    });
    assert.equal(repeated.versionId, stored.versionId);
    await assert.rejects(s3.putObject({
      bucket, key: 'integration/round-trip.txt', body: new TextEncoder().encode('different-payload'),
      contentType: 'text/plain', ifNoneMatch: '*',
    }), error => error?.code === 'AWS_S3_CONDITIONAL_WRITE_CONFLICT');

    await assert.rejects(s3.deleteObject({ bucket, key: 'integration/round-trip.txt', versionId: stored.versionId }), error => error?.code === 'AWS_S3_DELETE_DISABLED');
  } finally {
    if (objectCreated) {
      const versions = await clients.s3.send(new ListObjectVersionsCommand({ Bucket: bucket })).catch(() => null);
      for (const item of [...(versions?.Versions ?? []), ...(versions?.DeleteMarkers ?? [])]) {
        if (item.Key && item.VersionId) {
          await clients.s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: item.Key, VersionId: item.VersionId })).catch(() => undefined);
        }
      }
    }
    await clients.s3.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => undefined);
    if (keyArn) {
      await clients.kms.send(new ScheduleKeyDeletionCommand({ KeyId: keyArn, PendingWindowInDays: 7 })).catch(() => undefined);
    }
    if (encryptionKeyArn) {
      await clients.kms.send(new ScheduleKeyDeletionCommand({ KeyId: encryptionKeyArn, PendingWindowInDays: 7 })).catch(() => undefined);
    }
    destroyAwsClients(clients);
  }
});
