import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type PCCUserCommandIdempotencyDocument = HydratedDocument<PCCUserCommandIdempotencySchema>;

/** Durable idempotency receipt; written in the same transaction as its command effects. */
@Schema({ collection: 'pcc_user_command_idempotency', timestamps: true, versionKey: false, strict: 'throw' })
export class PCCUserCommandIdempotencySchema {
  @Prop({ type: String, required: true, immutable: true })
  commandName!: string;

  @Prop({ type: String, required: true, immutable: true })
  idempotencyKey!: string;

  @Prop({ type: String, required: true, immutable: true })
  requestFingerprint!: string;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true, immutable: true })
  result!: Record<string, unknown>;

  @Prop({ type: Date, required: true, immutable: true })
  expiresAt!: Date;

  createdAt!: Date;
  updatedAt!: Date;
}

export const PCCUserCommandIdempotencySchemaFactory = SchemaFactory.createForClass(PCCUserCommandIdempotencySchema);
PCCUserCommandIdempotencySchemaFactory.index(
  { commandName: 1, idempotencyKey: 1 },
  { unique: true, name: 'uq_pcc_user_command_idempotency_key' },
);
PCCUserCommandIdempotencySchemaFactory.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'ttl_pcc_user_command_idempotency_expiry' },
);
