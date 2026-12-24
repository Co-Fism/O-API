import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ collection: 'seller_application_lifecycle_audit', versionKey: false, strict: true })
export class SellerApplicationLifecycleAuditSchema {
  @Prop({ type: String, required: true, unique: true, immutable: true })
  eventId!: string;

  @Prop({ type: Date, required: true, immutable: true, index: true })
  occurredAt!: Date;

  @Prop({ type: String, required: true, immutable: true, index: true })
  operation!: string;

  @Prop({ type: String, default: null, immutable: true, index: true })
  applicationId?: string | null;

  @Prop({ type: String, default: null, immutable: true })
  documentId?: string | null;

  @Prop({ type: String, default: null, immutable: true, index: true })
  actorId?: string | null;

  @Prop({ type: String, default: null, immutable: true })
  actorRole?: string | null;

  @Prop({ type: String, required: true, immutable: true })
  method!: string;

  @Prop({ type: String, required: true, immutable: true })
  route!: string;

  @Prop({ type: String, enum: ['PRE_COMMIT_INTENT', 'HTTP_OUTCOME'], immutable: true })
  evidenceType?: 'PRE_COMMIT_INTENT' | 'HTTP_OUTCOME';

  @Prop({ type: String, required: true, enum: ['ATTEMPTED', 'SUCCESS', 'REJECTED', 'ERROR'], immutable: true })
  outcome!: 'ATTEMPTED' | 'SUCCESS' | 'REJECTED' | 'ERROR';

  @Prop({ type: Number, required: true, immutable: true })
  statusCode!: number;

  @Prop({ type: Number, required: true, min: 0, immutable: true })
  durationMs!: number;

  @Prop({ type: String, required: true, immutable: true })
  correlationId!: string;

  @Prop({ type: String, required: true, immutable: true })
  integrityHmac!: string;
}

export type SellerApplicationLifecycleAuditDocument = HydratedDocument<SellerApplicationLifecycleAuditSchema>;
export const SellerApplicationLifecycleAuditSchemaFactory = SchemaFactory.createForClass(SellerApplicationLifecycleAuditSchema);
SellerApplicationLifecycleAuditSchemaFactory.index({ applicationId: 1, occurredAt: -1 });
SellerApplicationLifecycleAuditSchemaFactory.index({ actorId: 1, occurredAt: -1 });
SellerApplicationLifecycleAuditSchemaFactory.index({ operation: 1, occurredAt: -1 });
