import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import test from 'node:test';
import { AwsKmsAuditCryptoProvider, CompositeAuditCryptoProvider, HmacSha256AuditSigner, StaticAuditKeyring } from '../src/Shared/EventAudit/index.ts';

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

test('AWS KMS key rotation preserves old KMS and legacy HMAC verification', async () => {
  const oldArn = 'arn:aws:kms:eu-central-1:123456789012:key/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const newArn = 'arn:aws:kms:eu-central-1:123456789012:key/99999999-8888-4777-8666-555555555555';
  const oldPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const newPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKey = pair => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const metadata = keyMaterial => ({ keyMaterial, keySpec: 'ECC_NIST_P256',
    keyUsage: 'SIGN_VERIFY', signingAlgorithms: ['ECDSA_SHA_256'] });
  const oldProvider = new AwsKmsAuditCryptoProvider(oldArn, { [oldArn]: metadata(publicKey(oldPair)) },
    async input => ({ KeyId: oldArn, SigningAlgorithm: 'ECDSA_SHA_256',
      Signature: cryptoSign('sha256', canonicalBytes, oldPair.privateKey) }));
  const newProvider = new AwsKmsAuditCryptoProvider(newArn, {
    [oldArn]: metadata(publicKey(oldPair)),
    [newArn]: metadata(publicKey(newPair)),
  }, async input => ({ KeyId: newArn, SigningAlgorithm: 'ECDSA_SHA_256',
    Signature: cryptoSign('sha256', canonicalBytes, newPair.privateKey) }));
  const oldSignature = await oldProvider.signWithKey(oldArn, canonicalBytes);
  const newSignature = await newProvider.signWithKey(newArn, canonicalBytes);
  const legacy = new HmacSha256AuditSigner(new StaticAuditKeyring('legacy-v1', {
    'legacy-v1': Buffer.from('legacy-audit-key-material-32-bytes'),
  }));
  const legacySignature = await legacy.signWithKey('legacy-v1', canonicalBytes);
  const composite = new CompositeAuditCryptoProvider(newProvider, [newProvider, oldProvider, legacy]);

  assert.equal(await composite.verify(oldArn, oldSignature.signatureAlgorithm, canonicalBytes, oldSignature.signature), true);
  assert.equal(await composite.verify(newArn, newSignature.signatureAlgorithm, canonicalBytes, newSignature.signature), true);
  assert.equal(await composite.verify('legacy-v1', legacySignature.signatureAlgorithm, canonicalBytes, legacySignature.signature), true);
  assert.equal((await composite.activeKeyId()), newArn);
});
