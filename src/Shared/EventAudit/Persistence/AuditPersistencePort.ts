import type { ClientSession } from 'mongoose';
import type { AuditRecord } from '../Contracts/AuditRecord.js';
import type { AuditSignatureAlgorithm } from './AuditKeyProvider.js';

export interface StoredAuditRecord {
  auditId: string;
  streamId: string;
  sequence: number;
  record: AuditRecord;
  previousHash: string;
  recordHash: string;
  keyId: string;
  signature: string;
  signatureAlgorithm?: AuditSignatureAlgorithm;
  appendedAt: Date;
}

export interface AuditStreamVerification {
  streamId: string;
  checked: number;
  valid: boolean;
  complete: boolean;
  firstInvalidSequence: number | null;
  reason: 'OK' | 'SEQUENCE_GAP' | 'PREVIOUS_HASH_MISMATCH' | 'SIGNATURE_INVALID' | 'RECORD_HASH_MISMATCH';
}

export interface AuditPersistencePort {
  /** Must share the caller's transaction for evidence coupled to a business mutation. */
  append(record: AuditRecord, streamId: string, session: ClientSession): Promise<StoredAuditRecord>;
  verifyStream(streamId: string, options?: { afterSequence?: number; limit?: number }): Promise<AuditStreamVerification>;
}
