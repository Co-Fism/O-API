import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import test from 'node:test';
import {
  AwsS3AuditCheckpointVerifier,
  createAuditSignatureBytes,
} from '../src/Shared/EventAudit/index.ts';

const keyArn = 'arn:aws:kms:eu-central-1:123456789012:key/11111111-2222-4333-8444-555555555555';
const streamId = 'tenant/checkpoint-verifier-test/module/SellerApplication';
const streamIdHash = createHash('sha256').update(streamId).digest('hex');
const bucket = 'oapi-audit-checkpoints';
const prefix = 'audit-checkpoints/v1';

function fixture() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const crypto = {
    activeSignatureAlgorithm: 'AWS_KMS_ECDSA_SHA_256',
    async activeKeyId() { return keyArn; },
    async signWithKey() { throw new Error('verification-only fixture'); },
    async verify(keyId, algorithm, bytes, signature) {
      if (keyId !== keyArn || algorithm !== 'AWS_KMS_ECDSA_SHA_256') return false;
      try {
        const decoded = Buffer.from(signature, 'base64url');
        return decoded.toString('base64url') === signature &&
          cryptoVerify('sha256', bytes, { key: pair.publicKey, dsaEncoding: 'der' }, decoded);
      } catch { return false; }
    },
  };
  const objects = new Map();
  const versions = [];
  const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) :
    Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
      '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  function addCheckpoint(sequence, previousHash, recordHash) {
    const appendedAt = new Date(Date.UTC(2026, 11, 4, 12, 0, sequence));
    const signatureBytes = createAuditSignatureBytes({
      streamId, sequence, previousHash, recordHash, keyId: keyArn,
      appendedAt, signatureAlgorithm: 'AWS_KMS_ECDSA_SHA_256',
    });
    const signature = cryptoSign('sha256', signatureBytes, pair.privateKey).toString('base64url');
    const retainedUntil = new Date('2036-12-04T12:00:00.000Z');
    const checkpoint = {
      schemaVersion: 1, streamIdHash, sequence, previousHash, recordHash, keyId: keyArn,
      signatureAlgorithm: 'AWS_KMS_ECDSA_SHA_256', signature,
      appendedAt: appendedAt.toISOString(), retainedUntil: retainedUntil.toISOString(),
    };
    const key = prefix + '/' + streamIdHash + '/' + String(sequence).padStart(20, '0') + '.json';
    const versionId = 'version-' + sequence;
    objects.set(key + ':' + versionId, {
      Body: Buffer.from(canonical(checkpoint)),
      ChecksumSHA256: createHash('sha256').update(Buffer.from(canonical(checkpoint))).digest('base64'),
      VersionId: versionId,
      ObjectLockMode: 'COMPLIANCE',
      RetainUntilDate: retainedUntil,
    });
    versions.push({ Key: key, VersionId: versionId, IsLatest: true });
    return recordHash;
  }
  const hash1 = 'a'.repeat(64);
  const hash2 = 'b'.repeat(64);
  addCheckpoint(1, '0'.repeat(64), hash1);
  addCheckpoint(2, hash1, hash2);
  const verifier = new AwsS3AuditCheckpointVerifier(bucket, crypto,
    async input => {
      assert.equal(input.Bucket, bucket);
      assert.equal(input.Prefix, prefix + '/' + streamIdHash + '/');
      return { Versions: versions, DeleteMarkers: [], IsTruncated: false };
    },
    async input => {
      const object = objects.get(input.Key + ':' + input.VersionId);
      if (!object) throw new Error('S3_OBJECT_VERSION_NOT_FOUND');
      return object;
    });
  return { verifier, crypto, versions, objects, hash1, hash2 };
}

test('independent S3 verifier validates the full immutable chain and matches MongoDB head', async () => {
  const { verifier, hash2 } = fixture();
  const result = await verifier.verifyStream(streamId, { sequence: 2, recordHash: hash2 });
  assert.deepEqual(result, {
    streamId, checked: 2, valid: true, complete: true, latestSequence: 2,
    latestRecordHash: hash2, firstInvalidSequence: null, reason: 'OK',
  });
});

test('independent S3 verifier detects database rollback and missing external anchors', async () => {
  const { verifier, hash1, hash2 } = fixture();
  const rolledBack = await verifier.verifyStream(streamId, { sequence: 1, recordHash: hash1 });
  assert.equal(rolledBack.valid, false);
  assert.equal(rolledBack.reason, 'DATABASE_HEAD_BEHIND_EXTERNAL_CHECKPOINT');
  const ahead = await verifier.verifyStream(streamId, { sequence: 3, recordHash: 'c'.repeat(64) });
  assert.equal(ahead.valid, false);
  assert.equal(ahead.reason, 'EXTERNAL_CHECKPOINT_BEHIND_DATABASE');
  const mismatch = await verifier.verifyStream(streamId, { sequence: 2, recordHash: 'c'.repeat(64) });
  assert.equal(mismatch.valid, false);
  assert.equal(mismatch.reason, 'DATABASE_HEAD_HASH_MISMATCH');
  assert.equal(hash2, 'b'.repeat(64));
});

test('independent S3 verifier rejects gaps, delete markers and duplicate object versions', async () => {
  const { verifier, crypto, versions } = fixture();
  const missing = new AwsS3AuditCheckpointVerifier(bucket, crypto,
    async () => ({ Versions: [versions[1]], DeleteMarkers: [], IsTruncated: false }),
    async () => { throw new Error('unexpected read'); });
  const gap = await missing.verifyStream(streamId);
  assert.equal(gap.valid, false);
  assert.equal(gap.reason, 'S3_CHECKPOINT_SEQUENCE_GAP');

  const deleted = new AwsS3AuditCheckpointVerifier(bucket, crypto,
    async () => ({ Versions: versions, DeleteMarkers: [{ Key: versions[0].Key, VersionId: 'delete-marker', IsLatest: true }], IsTruncated: false }),
    async () => { throw new Error('unexpected read'); });
  assert.equal((await deleted.verifyStream(streamId)).reason, 'S3_CHECKPOINT_DELETE_MARKER_FOUND');

  const duplicateVersions = new AwsS3AuditCheckpointVerifier(bucket, crypto,
    async () => ({ Versions: [...versions, { ...versions[0], VersionId: 'older-version', IsLatest: false }], DeleteMarkers: [], IsTruncated: false }),
    async () => { throw new Error('unexpected read'); });
  assert.equal((await duplicateVersions.verifyStream(streamId)).reason, 'S3_CHECKPOINT_DUPLICATE_VERSION');
});

test('independent S3 verifier never treats a bounded partial scan as complete', async () => {
  const { verifier, crypto } = fixture();
  const bounded = new AwsS3AuditCheckpointVerifier(bucket, crypto,
    async () => ({ Versions: [
      { Key: prefix + '/' + streamIdHash + '/00000000000000000001.json', VersionId: 'v1', IsLatest: true },
      { Key: prefix + '/' + streamIdHash + '/00000000000000000002.json', VersionId: 'v2', IsLatest: true },
    ], DeleteMarkers: [], IsTruncated: false }),
    async () => { throw new Error('scan must stop at configured bound'); },
    { maxCheckpoints: 1 });
  const result = await bounded.verifyStream(streamId);
  assert.equal(result.valid, true);
  assert.equal(result.complete, false);
  assert.equal(result.reason, 'CHECKPOINT_SCAN_LIMIT_REACHED');
});

test('independent S3 verifier rejects checksum and signature corruption', async () => {
  const { verifier, versions, objects } = fixture();
  const firstKey = versions[0].Key + ':' + versions[0].VersionId;
  const original = objects.get(firstKey);
  objects.set(firstKey, { ...original, ChecksumSHA256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' });
  const checksum = await verifier.verifyStream(streamId);
  assert.equal(checksum.valid, false);
  assert.equal(checksum.reason, 'S3_CHECKPOINT_IMMUTABILITY_METADATA_INVALID');

  objects.set(firstKey, original);
  const altered = JSON.parse(Buffer.from(original.Body).toString('utf8'));
  altered.signature = Buffer.from('invalid-signature').toString('base64url');
  const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) :
    Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
      '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  const alteredBody = Buffer.from(canonical(altered));
  objects.set(firstKey, { ...original, Body: alteredBody,
    ChecksumSHA256: createHash('sha256').update(alteredBody).digest('base64') });
  const signature = await verifier.verifyStream(streamId);
  assert.equal(signature.valid, false);
  assert.equal(signature.reason, 'S3_CHECKPOINT_SIGNATURE_INVALID');
});

test('independent S3 verifier follows version pagination and rejects a repeated cursor', async () => {
  const { crypto, versions, objects, hash2 } = fixture();
  let page = 0;
  const paginated = new AwsS3AuditCheckpointVerifier(bucket, crypto,
    async input => {
      page += 1;
      if (page === 1) return { Versions: [versions[0]], DeleteMarkers: [], IsTruncated: true,
        NextKeyMarker: versions[0].Key, NextVersionIdMarker: versions[0].VersionId };
      assert.equal(input.KeyMarker, versions[0].Key);
      assert.equal(input.VersionIdMarker, versions[0].VersionId);
      return { Versions: [versions[1]], DeleteMarkers: [], IsTruncated: false };
    },
    async input => objects.get(input.Key + ':' + input.VersionId));
  const valid = await paginated.verifyStream(streamId, { sequence: 2, recordHash: hash2 });
  assert.equal(valid.valid, true);
  assert.equal(valid.checked, 2);

  let repeatedCalls = 0;
  const repeated = new AwsS3AuditCheckpointVerifier(bucket, crypto,
    async () => {
      repeatedCalls += 1;
      return { Versions: [], DeleteMarkers: [], IsTruncated: true, NextKeyMarker: 'same-cursor' };
    },
    async () => { throw new Error('unexpected read'); });
  const invalid = await repeated.verifyStream(streamId);
  assert.equal(invalid.valid, false);
  assert.equal(invalid.reason, 'S3_VERSION_LIST_CURSOR_REPEATED');
  assert.equal(repeatedCalls, 2);
});
