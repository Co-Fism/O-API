import type { AuditRecord } from './AuditRecord.js';

/** Stable, bounded stream identity derived only from trusted audit scope. */
export function createAuditStreamId(record: Pick<AuditRecord, 'module' | 'tenantId'>): string {
  const scope = record.tenantId ? 'tenant/' + encodeURIComponent(record.tenantId) : 'global';
  const streamId = scope + '/module/' + encodeURIComponent(record.module);
  if (streamId.length > 191) throw new TypeError('AUDIT_STREAM_ID_TOO_LONG');
  return streamId;
}
