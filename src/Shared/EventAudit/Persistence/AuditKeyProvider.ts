import { createHmac, timingSafeEqual } from 'node:crypto';

export const AUDIT_KEY_PROVIDER = Symbol.for('O_API_AUDIT_KEY_PROVIDER');
export type AuditSignatureAlgorithm = 'HMAC_SHA256' | 'AWS_KMS_ECDSA_SHA_256';

export interface AuditKeyProvider {
  /** Legacy/local key-material contract. Never use this contract for AWS KMS keys. */
  activeKey(): { keyId: string; secret: Buffer };
  keyById(keyId: string): Buffer | null;
}

export interface AuditSignature {
  keyId: string;
  signature: string;
  signatureAlgorithm: AuditSignatureAlgorithm;
}

/** Async crypto boundary: production implementations may call a remote HSM/KMS. */
export interface AuditCryptoProvider {
  readonly activeSignatureAlgorithm: AuditSignatureAlgorithm;
  activeKeyId(): Promise<string>;
  signWithKey(keyId: string, canonicalBytes: Buffer): Promise<AuditSignature>;
  verify(keyId: string, signatureAlgorithm: AuditSignatureAlgorithm, canonicalBytes: Buffer, signature: string): Promise<boolean>;
}

export class HmacSha256AuditSigner implements AuditCryptoProvider {
  readonly activeSignatureAlgorithm = 'HMAC_SHA256' as const;
  constructor(private readonly keys: AuditKeyProvider) {}

  async activeKeyId(): Promise<string> {
    const active = this.keys.activeKey();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(active.keyId) || !Buffer.isBuffer(active.secret) || active.secret.length < 32) {
      throw new Error('AUDIT_ACTIVE_KEY_INVALID');
    }
    return active.keyId;
  }

  async signWithKey(keyId: string, canonicalBytes: Buffer): Promise<AuditSignature> {
    const secret = this.keys.keyById(keyId);
    if (!secret || !Buffer.isBuffer(secret) || secret.length < 32) throw new Error('AUDIT_SIGNING_KEY_UNAVAILABLE');
    return { keyId, signatureAlgorithm: this.activeSignatureAlgorithm,
      signature: createHmac('sha256', secret).update(canonicalBytes).digest('hex') };
  }

  async verify(keyId: string, algorithm: AuditSignatureAlgorithm, canonicalBytes: Buffer, signature: string): Promise<boolean> {
    if (algorithm !== this.activeSignatureAlgorithm || !/^[A-Za-z0-9._-]{1,80}$/.test(keyId) || !/^[a-f0-9]{64}$/.test(signature)) return false;
    const secret = this.keys.keyById(keyId);
    if (!secret || !Buffer.isBuffer(secret) || secret.length < 32) return false;
    const expected = createHmac('sha256', secret).update(canonicalBytes).digest();
    const actual = Buffer.from(signature, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
}

/** Routes new signatures to one active provider and historical verification by algorithm. */
export class CompositeAuditCryptoProvider implements AuditCryptoProvider {
  readonly activeSignatureAlgorithm: AuditSignatureAlgorithm;
  constructor(private readonly active: AuditCryptoProvider, private readonly verifiers: readonly AuditCryptoProvider[] = [active]) {
    this.activeSignatureAlgorithm = active.activeSignatureAlgorithm;
    if (!this.verifiers.includes(active)) throw new TypeError('AUDIT_ACTIVE_PROVIDER_MUST_BE_A_VERIFIER');
  }
  activeKeyId(): Promise<string> { return this.active.activeKeyId(); }
  signWithKey(keyId: string, bytes: Buffer): Promise<AuditSignature> { return this.active.signWithKey(keyId, bytes); }
  async verify(keyId: string, algorithm: AuditSignatureAlgorithm, bytes: Buffer, signature: string): Promise<boolean> {
    const candidates = this.verifiers.filter(provider => provider.activeSignatureAlgorithm === algorithm);
    for (const provider of candidates) if (await provider.verify(keyId, algorithm, bytes, signature)) return true;
    return false;
  }
}

export class StaticAuditKeyring implements AuditKeyProvider {
  private readonly keys: ReadonlyMap<string, Buffer>;
  constructor(private readonly activeId: string, entries: Readonly<Record<string, Buffer>>) {
    const copy = new Map<string, Buffer>();
    for (const [id, secret] of Object.entries(entries)) {
      if (!/^[A-Za-z0-9._-]{1,80}$/.test(id) || !Buffer.isBuffer(secret) || secret.length < 32) throw new TypeError('AUDIT_KEYRING_ENTRY_INVALID');
      copy.set(id, Buffer.from(secret));
    }
    if (!copy.has(activeId)) throw new TypeError('AUDIT_ACTIVE_KEY_NOT_PRESENT');
    this.keys = copy;
  }
  activeKey(): { keyId: string; secret: Buffer } {
    const secret = this.keys.get(this.activeId);
    if (!secret) throw new Error('AUDIT_ACTIVE_KEY_UNAVAILABLE');
    return { keyId: this.activeId, secret: Buffer.from(secret) };
  }
  keyById(keyId: string): Buffer | null {
    const secret = this.keys.get(keyId);
    return secret ? Buffer.from(secret) : null;
  }
}
