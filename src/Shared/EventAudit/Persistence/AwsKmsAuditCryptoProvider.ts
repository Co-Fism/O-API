import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import type { AuditCryptoProvider, AuditSignature, AuditSignatureAlgorithm } from './AuditKeyProvider.js';

export interface AwsKmsSignInput {
  KeyId: string; Message: Uint8Array; MessageType: 'DIGEST'; SigningAlgorithm: 'ECDSA_SHA_256';
}
export interface AwsKmsSignOutput { KeyId?: string; Signature?: Uint8Array; SigningAlgorithm?: string; }
export type AwsKmsSignOperation = (input: AwsKmsSignInput) => Promise<AwsKmsSignOutput>;
const KEY_ARN = /^arn:[A-Za-z0-9-]+:kms:[a-z0-9-]+:\d{12}:key\/[A-Za-z0-9-]+$/;

/**
 * Inject an AWS SDK v3 operation implemented as input => kmsClient.send(new SignCommand(input)).
 * Only public GetPublicKey material is loaded in-process; private key material never leaves KMS.
 */
export class AwsKmsAuditCryptoProvider implements AuditCryptoProvider {
  readonly activeSignatureAlgorithm = 'AWS_KMS_ECDSA_SHA_256' as const;
  private readonly publicKeys: ReadonlyMap<string, ReturnType<typeof createPublicKey>>;

  constructor(private readonly activeKeyArn: string, publicKeys: Readonly<Record<string, string | Uint8Array>>,
    private readonly signOperation: AwsKmsSignOperation) {
    if (!KEY_ARN.test(activeKeyArn) || typeof signOperation !== 'function') throw new TypeError('AWS_KMS_AUDIT_CONFIGURATION_INVALID');
    const parsed = new Map<string, ReturnType<typeof createPublicKey>>();
    for (const [keyArn, material] of Object.entries(publicKeys)) {
      if (!KEY_ARN.test(keyArn) || !((typeof material === 'string' && material.includes('BEGIN PUBLIC KEY')) ||
        (material instanceof Uint8Array && material.byteLength >= 64 && material.byteLength <= 4096))) {
        throw new TypeError('AWS_KMS_AUDIT_PUBLIC_KEY_INVALID');
      }
      const publicKey = createPublicKey(typeof material === 'string' ? material :
        { key: Buffer.from(material), format: 'der', type: 'spki' });
      if (publicKey.asymmetricKeyType !== 'ec' ||
          publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        throw new TypeError('AWS_KMS_AUDIT_PUBLIC_KEY_MUST_BE_P256');
      }
      parsed.set(keyArn, publicKey);
    }
    if (!parsed.has(activeKeyArn)) throw new TypeError('AWS_KMS_ACTIVE_PUBLIC_KEY_MISSING');
    this.publicKeys = parsed;
  }

  async activeKeyId(): Promise<string> {
    if (!this.publicKeys.has(this.activeKeyArn)) throw new Error('AWS_KMS_ACTIVE_PUBLIC_KEY_MISSING');
    return this.activeKeyArn;
  }

  async signWithKey(keyId: string, canonicalBytes: Buffer): Promise<AuditSignature> {
    if (keyId !== this.activeKeyArn) throw new Error('AWS_KMS_AUDIT_SIGNING_KEY_NOT_ACTIVE');
    const result = await this.signOperation({ KeyId: keyId,
      Message: createHash('sha256').update(canonicalBytes).digest(),
      MessageType: 'DIGEST', SigningAlgorithm: 'ECDSA_SHA_256' });
    if (result.KeyId !== keyId || result.SigningAlgorithm !== 'ECDSA_SHA_256' ||
      !(result.Signature instanceof Uint8Array) || result.Signature.length < 64 || result.Signature.length > 144) {
      throw new Error('AWS_KMS_AUDIT_SIGN_RESPONSE_INVALID');
    }
    return { keyId, signatureAlgorithm: this.activeSignatureAlgorithm,
      signature: Buffer.from(result.Signature).toString('base64url') };
  }

  async verify(keyId: string, algorithm: AuditSignatureAlgorithm, canonicalBytes: Buffer, signature: string): Promise<boolean> {
    if (algorithm !== this.activeSignatureAlgorithm || !this.publicKeys.has(keyId) ||
      !/^[A-Za-z0-9_-]{80,200}$/.test(signature)) return false;
    try {
      const decoded = Buffer.from(signature, 'base64url');
      if (decoded.length < 64 || decoded.length > 144 || decoded.toString('base64url') !== signature) return false;
      return verifySignature('sha256', canonicalBytes,
        { key: this.publicKeys.get(keyId)!, dsaEncoding: 'der' }, decoded);
    } catch { return false; }
  }
}
