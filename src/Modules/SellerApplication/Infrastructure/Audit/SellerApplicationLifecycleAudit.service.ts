import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  SellerApplicationLifecycleAuditSchema,
  type SellerApplicationLifecycleAuditDocument,
} from '../Schemas/SellerApplicationLifecycleAudit.schema.js';

export interface SellerApplicationLifecycleAuditRecord extends SellerApplicationLifecycleAuditEvent {
  eventId: string;
  occurredAt: Date;
  integrityHmac: string;
}

export interface SellerApplicationLifecycleAuditEvent {
  operation: string;
  applicationId?: string | null;
  documentId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  method: string;
  route: string;
  evidenceType?: 'PRE_COMMIT_INTENT' | 'HTTP_OUTCOME';
  outcome: 'ATTEMPTED' | 'SUCCESS' | 'REJECTED' | 'ERROR';
  statusCode: number;
  durationMs: number;
  correlationId: string;
}

@Injectable()
export class SellerApplicationLifecycleAuditService {
  constructor(
    @InjectModel(SellerApplicationLifecycleAuditSchema.name)
    private readonly model: Model<SellerApplicationLifecycleAuditDocument>,
  ) {}

  private integrityKey(): string {
    const key = process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY;
    if (!key || key.length < 32) {
      throw new ServiceUnavailableException('Seller application audit integrity is not configured.');
    }
    return key;
  }

  async record(event: SellerApplicationLifecycleAuditEvent): Promise<void> {
    const occurredAt = new Date();
    const eventId = randomUUID();
    const immutableEvent = {
      eventId,
      occurredAt,
      operation: event.operation.slice(0, 180),
      applicationId: event.applicationId ?? null,
      documentId: event.documentId ?? null,
      actorId: event.actorId ?? null,
      actorRole: event.actorRole ?? null,
      method: event.method.slice(0, 12),
      route: event.route.slice(0, 240),
      evidenceType: event.evidenceType ?? (event.method === 'INTERNAL' ? 'PRE_COMMIT_INTENT' : 'HTTP_OUTCOME'),
      outcome: event.outcome,
      statusCode: Math.max(100, Math.min(599, Math.trunc(event.statusCode))),
      durationMs: Math.max(0, Math.min(300_000, Math.trunc(event.durationMs))),
      correlationId: event.correlationId.slice(0, 100),
    };
    const integrityHmac = createHmac('sha256', this.integrityKey())
      .update(JSON.stringify(immutableEvent))
      .digest('hex');

    // Append-only by design: this service exposes insert only, never update/delete.
    await this.model.create({ ...immutableEvent, integrityHmac });
  }

  verifyIntegrity(event: SellerApplicationLifecycleAuditRecord): boolean {
    try {
      if (!/^[a-f0-9]{64}$/i.test(event.integrityHmac)) return false;
      const canonicalEvent = {
        eventId: event.eventId,
        occurredAt: event.occurredAt,
        operation: event.operation,
        applicationId: event.applicationId ?? null,
        documentId: event.documentId ?? null,
        actorId: event.actorId ?? null,
        actorRole: event.actorRole ?? null,
        method: event.method,
        route: event.route,
        ...(event.evidenceType ? { evidenceType: event.evidenceType } : {}),
        outcome: event.outcome,
        statusCode: event.statusCode,
        durationMs: event.durationMs,
        correlationId: event.correlationId,
      };
      const expected = createHmac('sha256', this.integrityKey())
        .update(JSON.stringify(canonicalEvent))
        .digest();
      const actual = Buffer.from(event.integrityHmac, 'hex');
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  async listByApplication(applicationId: string, requestedLimit = 200, requestedOffset = 0): Promise<{
    events: Array<{
      eventId: string;
      occurredAt: Date;
      operation: string;
      applicationId: string | null;
      documentId: string | null;
      actorId: string | null;
      actorRole: string | null;
      method: string;
      route: string;
      evidenceType: 'PRE_COMMIT_INTENT' | 'HTTP_OUTCOME';
      outcome: SellerApplicationLifecycleAuditEvent['outcome'];
      statusCode: number;
      durationMs: number;
      correlationId: string;
      integrityValid: boolean;
    }>;
    total: number;
  }> {
    const limit = Math.min(500, Math.max(1, Math.trunc(requestedLimit) || 200));
    const offset = Math.min(10_000, Math.max(0, Math.trunc(requestedOffset) || 0));
    const filter = { applicationId };
    const [records, total] = await Promise.all([
      this.model.find(filter).sort({ occurredAt: -1, eventId: -1 }).skip(offset).limit(limit).lean(),
      this.model.countDocuments(filter),
    ]);

    return {
      total,
      events: records.map((record) => {
        const auditRecord = record as unknown as SellerApplicationLifecycleAuditRecord;
        return {
          eventId: auditRecord.eventId,
          occurredAt: auditRecord.occurredAt,
          operation: auditRecord.operation,
          applicationId: auditRecord.applicationId ?? null,
          documentId: auditRecord.documentId ?? null,
          actorId: auditRecord.actorId ?? null,
          actorRole: auditRecord.actorRole ?? null,
          method: auditRecord.method,
          route: auditRecord.route,
          evidenceType: auditRecord.evidenceType ?? (auditRecord.method === 'INTERNAL' ? 'PRE_COMMIT_INTENT' : 'HTTP_OUTCOME'),
          outcome: auditRecord.outcome,
          statusCode: auditRecord.statusCode,
          durationMs: auditRecord.durationMs,
          correlationId: auditRecord.correlationId,
          integrityValid: this.verifyIntegrity(auditRecord),
        };
      }),
    };
  }
}
