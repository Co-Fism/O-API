import { createHmac, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  SellerApplicationLifecycleAuditSchema,
  type SellerApplicationLifecycleAuditDocument,
} from '../Schemas/SellerApplicationLifecycleAudit.schema.js';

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
    const key = process.env.SELLER_APPLICATION_AUDIT_HMAC_KEY ?? process.env.JWT_SECRET;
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
}
