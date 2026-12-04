import type { AuditSignatureAlgorithm } from './AuditKeyProvider.js';

export interface AuditSignaturePayload {
  streamId: string;
  sequence: number;
  previousHash: string;
  recordHash: string;
  keyId: string;
  appendedAt: Date;
  signatureAlgorithm?: AuditSignatureAlgorithm;
}

function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
}

/** Canonical bytes signed by Audit Engine and independently checked by checkpoint verifiers. */
export function createAuditSignatureBytes(input: AuditSignaturePayload): Buffer {
  return Buffer.from(canonical(input), 'utf8');
}
