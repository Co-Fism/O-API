import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';

import {
  SellerStatus,
  SellerVerificationStatus,
} from '../../Domain/Enums/SellerStatus.enum.js';
import { SellerTagSource } from '../../Domain/Enums/SellerTagSource.enum.js';

interface SellerRating {
  average: number;
  count: number;
}

interface SellerMetrics {
  completedOrders: number;
  cancelledOrders: number;
  responseRate: number | null;
  onTimeFulfillmentRate: number | null;
}

interface SellerTagDocument {
  key: string;
  label: string;
  source: SellerTagSource;
  assignedBy: string;
  assignedAt: Date;
}

export type SellerDocument = HydratedDocument<SellerSchema>;

@Schema({
  timestamps: true,
  collection: 'sellers',
})
export class SellerSchema {
  @Prop({ type: String, required: true, index: true })
  ownerUserId!: string;

  @Prop({
    type: String,
    required: true,
    trim: true,
    maxlength: 120,
  })
  name!: string;

  @Prop({
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    index: true,
  })
  slug!: string;

  @Prop({ type: String, default: '', maxlength: 4000 })
  description!: string;

  @Prop({ type: String, default: null })
  logoUrl!: string | null;

  @Prop({ type: String, default: null })
  coverUrl!: string | null;

  @Prop({ type: String, default: null })
  websiteUrl!: string | null;

  @Prop({ type: String, default: null })
  supportEmail!: string | null;

  @Prop({ type: String, default: null })
  supportPhone!: string | null;

  @Prop({ type: Object, default: () => ({}) })
  address!: Record<string, unknown>;

  @Prop({
    type: String,
    enum: Object.values(SellerStatus),
    default: SellerStatus.PENDING_REVIEW,
    index: true,
  })
  status!: SellerStatus;

  @Prop({
    type: String,
    enum: Object.values(SellerVerificationStatus),
    default: SellerVerificationStatus.UNVERIFIED,
  })
  verificationStatus!: SellerVerificationStatus;

  @Prop({
    type: [
      {
        key: { type: String, required: true },
        label: { type: String, required: true },
        source: {
          type: String,
          enum: Object.values(SellerTagSource),
          required: true,
        },
        assignedBy: { type: String, required: true },
        assignedAt: { type: Date, required: true },
      },
    ],
    default: () => [],
  })
  tags!: SellerTagDocument[];

  @Prop({
    type: Object,
    default: () => ({ average: 0, count: 0 }),
  })
  rating!: SellerRating;

  @Prop({
    type: Object,
    default: () => ({
      completedOrders: 0,
      cancelledOrders: 0,
      responseRate: null,
      onTimeFulfillmentRate: null,
    }),
  })
  metrics!: SellerMetrics;

  createdAt?: Date;
  updatedAt?: Date;
}

export const SellerSchemaFactory =
  SchemaFactory.createForClass(SellerSchema);

SellerSchemaFactory.index({ ownerUserId: 1, createdAt: -1 });
SellerSchemaFactory.index({ status: 1, 'rating.average': -1, createdAt: -1 });
SellerSchemaFactory.index({ status: 1, 'metrics.completedOrders': -1 });
SellerSchemaFactory.index({ status: 1, 'tags.key': 1 });
