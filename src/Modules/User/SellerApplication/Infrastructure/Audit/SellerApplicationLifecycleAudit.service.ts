import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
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
      throw new Error('Seller Application audit integrity key is not configured.');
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
}
