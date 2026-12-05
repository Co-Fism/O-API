import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import test from 'node:test';
import {
  createAwsKmsAuditCryptoProvider,
  createAwsS3AuditCheckpointAdapters,
  createAuditSignatureBytes,
} from '../src/Shared/EventAudit/index.ts';

const keyArn = 'arn:aws:kms:eu-central-1:123456789012:key/11111111-2222-4333-8444-555555555555';

test('EventAudit KMS adapter delegates signing and public-key loading to Shared/Aws facade', async () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicDer = pair.publicKey.export({ type: 'spki', format: 'der' });
  const kms = {
    async getPublicKey(keyId) {
      assert.equal(keyId, keyArn);
      return {
        keyId, keySpec: 'ECC_NIST_P256', keyUsage: 'SIGN_VERIFY',
        signingAlgorithms: ['ECDSA_SHA_256'], publicKey: publicDer,
      };
    },
    async sign(input) {
      assert.equal(input.keyId, keyArn);
      assert.equal(input.signingAlgorithm, 'ECDSA_SHA_256');
      assert.deepEqual(Buffer.from(input.digest), createHash('sha256').update(Buffer.from('shared-facade-test')).digest());
      const signature = cryptoSign('sha256', Buffer.from('shared-facade-test'), pair.privateKey);
      return { keyId: input.keyId, signature, signingAlgorithm: input.signingAlgorithm };
    },
  };
  const provider = await createAwsKmsAuditCryptoProvider(kms, {
    activeKeyArn: keyArn, verificationKeyArns: [keyArn],
  });
  const signed = await provider.signWithKey(keyArn, Buffer.from('shared-facade-test'));
  assert.equal(signed.signatureAlgorithm, 'AWS_KMS_ECDSA_SHA_256');
  assert.equal(await provider.verify(keyArn, signed.signatureAlgorithm, Buffer.from('shared-facade-test'), signed.signature), true);
});

test('EventAudit S3 checkpoint store maps domain persistence to Shared/Aws facade DTOs', async () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const appendedAt = new Date('2026-12-04T12:00:00.000Z');
  const input = {
    streamId: 'global/module/SellerApplication', sequence: 1,
    previousHash: '0'.repeat(64), recordHash: 'b'.repeat(64), keyId: keyArn,
    signatureAlgorithm: 'AWS_KMS_ECDSA_SHA_256',
    appendedAt,
  };
  const bytes = createAuditSignatureBytes(input);
  const signature = cryptoSign('sha256', bytes, pair.privateKey).toString('base64url');
  const crypto = {
    activeSignatureAlgorithm: 'AWS_KMS_ECDSA_SHA_256',
    async activeKeyId() { return keyArn; },
    async signWithKey() { throw new Error('not used'); },
    async verify(keyId, algorithm, candidate, value) {
      if (keyId !== keyArn || algorithm !== 'AWS_KMS_ECDSA_SHA_256') return false;
      const { verify } = await import('node:crypto');
      return verify('sha256', candidate, { key: publicPem, dsaEncoding: 'der' }, Buffer.from(value, 'base64url'));
    },
  };
  let put;
  const s3 = {
    async getBucketReadiness(bucket) {
      assert.equal(bucket, 'oapi-audit-checkpoints');
      return { versioningEnabled: true, objectLockEnabled: true };
    },
    async putObject(request) {
      put = request;
      return { versionId: 'version-1', etag: '"etag"', checksumSha256: request.checksumSha256 };
    },
    async getObject() { throw new Error('not expected'); },
    async getRetention() { throw new Error('not expected'); },
    async listObjectVersions() { return { versions: [], deleteMarkers: [], isTruncated: false, nextKeyMarker: null, nextVersionIdMarker: null }; },
  };
  const adapters = createAwsS3AuditCheckpointAdapters(s3, crypto, {
    bucket: 'oapi-audit-checkpoints', retentionDays: 3650,
  });
  const result = await adapters.store.publish({ ...input, signature });
  assert.equal(result.versionId, 'version-1');
  assert.equal(put.bucket, 'oapi-audit-checkpoints');
  assert.equal(put.ifNoneMatch, '*');
  assert.equal(put.objectLockMode, 'COMPLIANCE');
  assert.equal(put.checksumSha256, createHash('sha256').update(put.body).digest('base64'));
});
