import { createHmac, timingSafeEqual } from 'node:crypto';

export const AUDIT_KEY_PROVIDER = Symbol.for('O_API_AUDIT_KEY_PROVIDER');

/**
 * Key material is supplied by a secret manager/KMS adapter. The shared audit
 * engine never reads environment variables or silently falls back to another
 * application secret.
 */
export interface AuditKeyProvider {
  activeKey(): { keyId: string; secret: Buffer };
  keyById(keyId: string): Buffer | null;
}

export interface AuditSignature {
  keyId: string;
  signature: string;
}

export class HmacSha256AuditSigner {
  constructor(private readonly keys: AuditKeyProvider) {}

  activeKeyId(): string {
    const active = this.keys.activeKey();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(active.keyId) || !Buffer.isBuffer(active.secret) || active.secret.length < 32) {
      throw new Error('AUDIT_ACTIVE_KEY_INVALID');
    }
    return active.keyId;
  }

  sign(canonicalBytes: Buffer): AuditSignature {
    const active = this.keys.activeKey();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(active.keyId) ||
        !Buffer.isBuffer(active.secret) || active.secret.length < 32) {
      throw new Error('AUDIT_ACTIVE_KEY_INVALID');
    }
    return {
      keyId: active.keyId,
      signature: createHmac('sha256', active.secret).update(canonicalBytes).digest('hex'),
    };
  }

  signWithKey(keyId: string, canonicalBytes: Buffer): AuditSignature {
    const secret = this.keys.keyById(keyId);
    if (!secret || secret.length < 32) throw new Error('AUDIT_SIGNING_KEY_UNAVAILABLE');
    return { keyId, signature: createHmac('sha256', secret).update(canonicalBytes).digest('hex') };
  }

  verify(keyId: string, canonicalBytes: Buffer, signature: string): boolean {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(keyId) || !/^[a-f0-9]{64}$/.test(signature)) return false;
    const secret = this.keys.keyById(keyId);
    if (!secret || !Buffer.isBuffer(secret) || secret.length < 32) return false;
    const expected = createHmac('sha256', secret).update(canonicalBytes).digest();
    const actual = Buffer.from(signature, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
}

/**
 * Convenient in-process keyring for tests and single-process deployments.
 * Production should inject a KMS/secret-manager-backed implementation and
 * retain old verification keys until every signed record has expired under
 * an approved legal/retention policy.
 */
export class StaticAuditKeyring implements AuditKeyProvider {
  private readonly keys: ReadonlyMap<string, Buffer>;

  constructor(
    private readonly activeId: string,
    entries: Readonly<Record<string, Buffer>>,
  ) {
    const copy = new Map<string, Buffer>();
    for (const [id, secret] of Object.entries(entries)) {
      if (!/^[A-Za-z0-9._-]{1,80}$/.test(id) || !Buffer.isBuffer(secret) || secret.length < 32) {
        throw new TypeError('AUDIT_KEYRING_ENTRY_INVALID');
      }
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
