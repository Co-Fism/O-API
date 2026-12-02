import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export enum SellerDocumentAccessOperation {
  APPLICANT_DOCUMENT_DOWNLOAD = 'APPLICANT_DOCUMENT_DOWNLOAD',
  ADMIN_DOCUMENT_DOWNLOAD = 'ADMIN_DOCUMENT_DOWNLOAD',
  ADMIN_APPLICATION_DETAIL = 'ADMIN_APPLICATION_DETAIL',
  ADMIN_APPLICATION_LIST = 'ADMIN_APPLICATION_LIST',
  OPERATIONAL_APPLICATION_LIST = 'OPERATIONAL_APPLICATION_LIST',
}

export enum SellerDocumentAccessOutcome {
  SUCCESS = 'SUCCESS',
  DENIED = 'DENIED',
  NOT_FOUND = 'NOT_FOUND',
  FAILED = 'FAILED',
}

@Schema({ collection: 'seller_document_access_audit', versionKey: false })
export class SellerDocumentAccessAuditSchema {
  @Prop({ required: true, index: true }) applicationId!: string;
  @Prop({ required: true, index: true }) actorId!: string;
  @Prop({ required: true, enum: SellerDocumentAccessOperation }) operation!: SellerDocumentAccessOperation;
  @Prop({ type: String, default: null }) documentId?: string | null;
  @Prop({ required: true, enum: SellerDocumentAccessOutcome }) outcome!: SellerDocumentAccessOutcome;
  @Prop({ required: true, default: Date.now, index: true }) occurredAt!: Date;
}

export type SellerDocumentAccessAuditDocument = HydratedDocument<SellerDocumentAccessAuditSchema>;
export const SellerDocumentAccessAuditSchemaFactory = SchemaFactory.createForClass(SellerDocumentAccessAuditSchema);
SellerDocumentAccessAuditSchemaFactory.index({ applicationId: 1, occurredAt: -1 });
SellerDocumentAccessAuditSchemaFactory.index({ actorId: 1, occurredAt: -1 });
