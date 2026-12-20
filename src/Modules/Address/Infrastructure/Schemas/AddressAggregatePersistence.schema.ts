import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types, type HydratedDocument } from 'mongoose';

export type AddressAggregatePersistenceDocument = HydratedDocument<AddressAggregatePersistenceSchema>;

/**
 * Versioned aggregate storage lives in its own collection. The legacy
 * "addresses" collection and its ObjectId documents are intentionally untouched.
 */
@Schema({ collection: 'address_aggregates', timestamps: false, versionKey: false })
export class AddressAggregatePersistenceSchema {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  aggregateId!: Types.ObjectId;

  @Prop({ type: String, required: true, index: true })
  ownerUserId!: string;

  @Prop({ type: String, required: false, maxlength: 36 })
  creationRequestId?: string;

  @Prop({ type: String, required: false, match: /^[a-f0-9]{64}$/ })
  creationRequestFingerprint?: string;

  @Prop({ type: String, required: true })
  label!: string;

  @Prop({ type: Object, required: true })
  location!: Record<string, unknown>;

  @Prop({ type: Object, required: true })
  details!: Record<string, unknown>;

  @Prop({ type: String, required: false, default: null })
  postalCode?: string | null;

  @Prop({ type: Object, required: true })
  buyer!: Record<string, unknown>;

  @Prop({ type: Object, required: true })
  recipient!: Record<string, unknown>;

  @Prop({ type: Boolean, required: true, default: false })
  isDefault!: boolean;

  @Prop({ type: Number, required: true, min: 1 })
  version!: number;

  @Prop({ type: Date, required: true })
  createdAt!: Date;

  @Prop({ type: Date, required: true })
  updatedAt!: Date;

  @Prop({ type: Date, required: false, default: null })
  deletedAt?: Date | null;
}

export const AddressAggregatePersistenceSchemaFactory =
  SchemaFactory.createForClass(AddressAggregatePersistenceSchema);

AddressAggregatePersistenceSchemaFactory.index(
  { aggregateId: 1 },
  { unique: true, name: 'uniq_address_aggregate_id' },
);

AddressAggregatePersistenceSchemaFactory.index(
  { ownerUserId: 1, createdAt: -1, aggregateId: -1 },
  { name: 'address_aggregate_owner_listing' },
);

AddressAggregatePersistenceSchemaFactory.index(
  { ownerUserId: 1 },
  {
    unique: true,
    name: 'uniq_active_default_address_per_owner',
    partialFilterExpression: {
      isDefault: true,
      deletedAt: null,
    },
  },
);

AddressAggregatePersistenceSchemaFactory.index(
  { ownerUserId: 1, creationRequestId: 1 },
  {
    unique: true,
    name: 'uniq_address_create_request_per_owner',
    partialFilterExpression: { creationRequestId: { $type: 'string' } },
  },
);
