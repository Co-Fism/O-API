import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';

export type SellerProductLinkDocument =
  HydratedDocument<SellerProductLinkSchema>;

@Schema({
  timestamps: true,
  collection: 'seller_product_links',
})
export class SellerProductLinkSchema {
  @Prop({ type: String, required: true, index: true })
  sellerId!: string;

  @Prop({ type: String, required: true })
  sellerProductId!: string;

  @Prop({ type: String, required: true, index: true })
  masterProductId!: string;

  @Prop({ type: String, required: true, index: true })
  approvalStatus!: string;

  @Prop({ type: Date, default: null })
  approvedAt!: Date | null;
}

export const SellerProductLinkSchemaFactory =
  SchemaFactory.createForClass(SellerProductLinkSchema);

SellerProductLinkSchemaFactory.index({
  sellerId: 1,
  approvalStatus: 1,
  approvedAt: -1,
});
