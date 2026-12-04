import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import test from 'node:test';
import { AwsKmsAuditCryptoProvider } from '../src/Shared/EventAudit/index.ts';

const keyArn = 'arn:aws:kms:eu-central-1:123456789012:key/11111111-2222-4333-8444-555555555555';
const canonicalBytes = Buffer.from('canonical audit bytes for AWS KMS');

function fixture() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const operation = async input => {
    assert.equal(input.KeyId, keyArn);
    assert.equal(input.MessageType, 'DIGEST');
    assert.equal(input.SigningAlgorithm, 'ECDSA_SHA_256');
    assert.deepEqual(Buffer.from(input.Message), createHash('sha256').update(canonicalBytes).digest());
    return { KeyId: keyArn, SigningAlgorithm: 'ECDSA_SHA_256',
      Signature: cryptoSign('sha256', canonicalBytes, pair.privateKey) };
  };
  return new AwsKmsAuditCryptoProvider(keyArn, { [keyArn]: { keyMaterial: publicPem, keySpec: 'ECC_NIST_P256', keyUsage: 'SIGN_VERIFY', signingAlgorithms: ['ECDSA_SHA_256'] } }, operation);
}

test('AWS KMS audit adapter signs SHA-256 digests and verifies with pinned public key', async () => {
  const provider = fixture();
  const keyId = await provider.activeKeyId();
  const signed = await provider.signWithKey(keyId, canonicalBytes);
  assert.equal(signed.keyId, keyArn);
  assert.equal(signed.signatureAlgorithm, 'AWS_KMS_ECDSA_SHA_256');
  assert.equal(await provider.verify(keyArn, signed.signatureAlgorithm, canonicalBytes, signed.signature), true);
  assert.equal(await provider.verify(keyArn, signed.signatureAlgorithm, Buffer.from('tampered'), signed.signature), false);
  assert.equal(await provider.verify(keyArn, 'HMAC_SHA256', canonicalBytes, signed.signature), false);
});

test('AWS KMS adapter fails closed on wrong KMS identity or malformed signature response', async () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const wrongIdentity = new AwsKmsAuditCryptoProvider(keyArn, { [keyArn]: { keyMaterial: publicPem, keySpec: 'ECC_NIST_P256', keyUsage: 'SIGN_VERIFY', signingAlgorithms: ['ECDSA_SHA_256'] } }, async () => ({
    KeyId: 'arn:aws:kms:eu-central-1:123456789012:key/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    SigningAlgorithm: 'ECDSA_SHA_256', Signature: Buffer.alloc(70),
  }));
  await assert.rejects(() => wrongIdentity.signWithKey(keyArn, canonicalBytes), /AWS_KMS_AUDIT_SIGN_RESPONSE_INVALID/);
  const malformed = new AwsKmsAuditCryptoProvider(keyArn, { [keyArn]: { keyMaterial: publicPem, keySpec: 'ECC_NIST_P256', keyUsage: 'SIGN_VERIFY', signingAlgorithms: ['ECDSA_SHA_256'] } }, async () => ({
    KeyId: keyArn, SigningAlgorithm: 'ECDSA_SHA_256', Signature: Buffer.alloc(10),
  }));
  await assert.rejects(() => malformed.signWithKey(keyArn, canonicalBytes), /AWS_KMS_AUDIT_SIGN_RESPONSE_INVALID/);
});

test('AWS KMS adapter has no local signing fallback when KMS is unavailable', async () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const unavailable = new AwsKmsAuditCryptoProvider(keyArn, { [keyArn]: { keyMaterial: publicPem, keySpec: 'ECC_NIST_P256', keyUsage: 'SIGN_VERIFY', signingAlgorithms: ['ECDSA_SHA_256'] } }, async () => {
    throw new Error('KMS_UNAVAILABLE');
  });
  await assert.rejects(() => unavailable.signWithKey(keyArn, canonicalBytes), /KMS_UNAVAILABLE/);
});

test('AWS KMS adapter bounds remote signing time and aborts the SDK request', async () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  let aborted = false;
  const provider = new AwsKmsAuditCryptoProvider(keyArn, {
    [keyArn]: { keyMaterial: publicPem, keySpec: 'ECC_NIST_P256', keyUsage: 'SIGN_VERIFY', signingAlgorithms: ['ECDSA_SHA_256'] },
  }, async (_input, signal) => new Promise(() => {
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
  }), { timeoutMs: 100 });
  await assert.rejects(() => provider.signWithKey(keyArn, canonicalBytes), /AWS_KMS_AUDIT_SIGN_TIMEOUT/);
  assert.equal(aborted, true);
});
