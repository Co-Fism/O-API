import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import test from 'node:test';
import {
  AwsKmsAuditCryptoProvider,
  AwsS3ImmutableAuditCheckpointStore,
  createAuditSignatureBytes,
} from '../src/Shared/EventAudit/index.ts';

const keyArn = 'arn:aws:kms:eu-central-1:123456789012:key/11111111-2222-4333-8444-555555555555';
const appendedAt = new Date('2026-12-04T12:00:00.000Z');

function fixture() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const input = {
    streamId: 'global/module/SellerApplication',
    sequence: 42,
    previousHash: 'a'.repeat(64),
    recordHash: 'b'.repeat(64),
    keyId: keyArn,
    signatureAlgorithm: 'AWS_KMS_ECDSA_SHA_256',
    appendedAt,
  };
  const bytes = createAuditSignatureBytes(input);
  const signature = cryptoSign('sha256', bytes, pair.privateKey).toString('base64url');
  const crypto = new AwsKmsAuditCryptoProvider(keyArn, { [keyArn]: { keyMaterial: publicPem, keySpec: 'ECC_NIST_P256', keyUsage: 'SIGN_VERIFY', signingAlgorithms: ['ECDSA_SHA_256'] } }, async request => ({
    KeyId: keyArn,
    SigningAlgorithm: 'ECDSA_SHA_256',
    Signature: cryptoSign('sha256', Buffer.from(request.Message).equals(createHash('sha256').update(bytes).digest()) ? bytes : Buffer.from('wrong'), pair.privateKey),
  }));
  const checkpoint = { ...input, signature };
  const published = [];
  const getExistingObject = async () => {
    const last = published.at(-1);
    if (!last) throw new Error('NO_EXISTING_CHECKPOINT');
    return {
      Body: last.Body,
      VersionId: 'version-1',
      ObjectLockMode: 'COMPLIANCE',
      RetainUntilDate: last.ObjectLockRetainUntilDate,
    };
  };
  const store = new AwsS3ImmutableAuditCheckpointStore(
    'oapi-audit-checkpoints',
    crypto,
    async request => { published.push(request); return { VersionId: 'version-1' }; },
    getExistingObject,
    async () => ({ versioningEnabled: true, objectLockEnabled: true }),
    { retentionDays: 3650 },
  );
  return { store, checkpoint, published, getExistingObject };
}

test('S3 checkpoint uses conditional write, Compliance retention and checksum', async () => {
  const { store, checkpoint, published } = fixture();
  const result = await store.publish(checkpoint);
  assert.equal(result.alreadyPublished, false);
  assert.equal(result.versionId, 'version-1');
  assert.equal(published.length, 1);
  assert.equal(published[0].IfNoneMatch, '*');
  assert.equal(published[0].ObjectLockMode, 'COMPLIANCE');
  assert.equal(published[0].ObjectLockRetainUntilDate.toISOString(), '2036-12-01T12:00:00.000Z');
  assert.equal(published[0].ChecksumSHA256, createHash('sha256').update(published[0].Body).digest('base64'));
  assert.equal(published[0].Body.toString('utf8').includes(checkpoint.streamId), false, 'external checkpoint must not expose tenant-bearing stream identifiers');
  assert.equal(result.objectKey.includes(checkpoint.streamId), false, 'object key must not expose stream identifiers');
});

test('S3 checkpoint retries are idempotent only when the immutable object matches exactly', async () => {
  const { store, checkpoint, published, getExistingObject } = fixture();
  await store.publish(checkpoint);
  const duplicateStore = new AwsS3ImmutableAuditCheckpointStore(
    'oapi-audit-checkpoints',
    (store).crypto,
    async () => { const error = new Error('precondition'); error.name = 'PreconditionFailed'; throw error; },
    getExistingObject,
    async () => ({ versioningEnabled: true, objectLockEnabled: true }),
    { retentionDays: 3650 },
  );
  const duplicate = await duplicateStore.publish(checkpoint);
  assert.equal(duplicate.alreadyPublished, true);
  assert.equal(duplicate.versionId, 'version-1');
  assert.equal(published.length, 1);
});

test('S3 checkpoint fails closed on mutable bucket, signature mismatch or conflicting immutable key', async () => {
  const { store, checkpoint } = fixture();
  const mutable = new AwsS3ImmutableAuditCheckpointStore(
    'oapi-audit-checkpoints', store.crypto, async () => ({ VersionId: 'v' }),
    async () => { throw new Error('not expected'); },
    async () => ({ versioningEnabled: true, objectLockEnabled: false }),
    { retentionDays: 3650 },
  );
  await assert.rejects(() => mutable.publish(checkpoint), /AWS_S3_AUDIT_BUCKET_NOT_IMMUTABLE/);

  const badSignature = { ...checkpoint, recordHash: 'c'.repeat(64) };
  await assert.rejects(() => store.publish(badSignature), /AUDIT_CHECKPOINT_SIGNATURE_INVALID/);

  const conflicting = new AwsS3ImmutableAuditCheckpointStore(
    'oapi-audit-checkpoints', store.crypto,
    async () => { const error = new Error('precondition'); error.name = 'PreconditionFailed'; throw error; },
    async () => ({ Body: Buffer.from('different object'), VersionId: 'v2',
      ObjectLockMode: 'COMPLIANCE', RetainUntilDate: new Date('2040-01-01T00:00:00.000Z') }),
    async () => ({ versioningEnabled: true, objectLockEnabled: true }),
    { retentionDays: 3650 },
  );
  await assert.rejects(() => conflicting.publish(checkpoint), /AUDIT_CHECKPOINT_IMMUTABLE_KEY_CONFLICT/);
});
