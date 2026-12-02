import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export enum SellerApplicationStatus {
  DRAFT = 'DRAFT',
  CONTACT_VERIFICATION_PENDING = 'CONTACT_VERIFICATION_PENDING',
  PENDING_REVIEW = 'PENDING_REVIEW',
  IN_REVIEW = 'IN_REVIEW',
  CHANGES_REQUESTED = 'CHANGES_REQUESTED',
  REJECTED = 'REJECTED',
  APPROVED_ACTIVATION_PENDING = 'APPROVED_ACTIVATION_PENDING',
  ACTIVATION_IN_PROGRESS = 'ACTIVATION_IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  DECLINED = 'DECLINED',
  EXPIRED = 'EXPIRED',
}

@Schema({ _id: false })
export class SellerApplicationMessage {
  @Prop({ required: true }) id!: string;
  @Prop({ required: true, enum: ['APPLICANT', 'ADMIN', 'SUPPORT', 'SYSTEM'] }) senderType!: string;
  @Prop({ required: true }) senderId!: string;
  @Prop({ required: true, maxlength: 4000 }) body!: string;
  @Prop({ default: Date.now }) createdAt!: Date;
  @Prop({ default: false }) internal!: boolean;
}

@Schema({ timestamps: true, collection: 'seller_applications' })
export class SellerApplicationSchema {
  @Prop({ required: true, index: true }) applicantUserId!: string;
  @Prop({ required: true, enum: SellerApplicationStatus, default: SellerApplicationStatus.DRAFT, index: true }) status!: SellerApplicationStatus;
  @Prop({ type: Object, default: {} }) profile!: Record<string, unknown>;
  @Prop({ type: [String], default: [] }) documentRefs!: string[];
  @Prop({ type: String, enum: ['EMAIL', 'SMS'], default: null }) verifiedChannel?: string | null;
  @Prop({ type: String, default: null }) verifiedContact?: string | null;
  @Prop({ type: String, default: null }) reviewOwnerId?: string | null;
  @Prop({ type: String, default: null }) decisionActorId?: string | null;
  @Prop({ type: String, default: null }) decisionReason?: string | null;
  @Prop({ type: Date, default: null }) decidedAt?: Date | null;
  @Prop({ type: Date, default: null, index: true }) activationExpiresAt?: Date | null;
  @Prop({ type: String, default: null }) activationApprovedBy?: string | null;
  @Prop({ type: Date, default: null }) activatedAt?: Date | null;
  @Prop({ type: Date, default: null }) submittedAt?: Date | null;
  @Prop({ type: Number, default: 1 }) revision!: number;
  @Prop({ type: [SellerApplicationMessage], default: [] }) messages!: SellerApplicationMessage[];
  @Prop({ type: [Object], default: [] }) audit!: Array<Record<string, unknown>>;
  createdAt!: Date;
  updatedAt!: Date;
}
export type SellerApplicationDocument = HydratedDocument<SellerApplicationSchema>;
export const SellerApplicationSchemaFactory = SchemaFactory.createForClass(SellerApplicationSchema);
SellerApplicationSchemaFactory.index({ applicantUserId: 1, createdAt: -1 });
SellerApplicationSchemaFactory.index({ status: 1, submittedAt: -1 });
