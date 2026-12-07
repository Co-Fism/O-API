import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type PCCUserEventDocument = HydratedDocument<PCCUserEventSchema>;

/**
 * Append-only, versioned event record for PCCUsers.
 * Event payloads must contain control metadata only; never credentials,
 * tokens, OTP values, or other authentication secrets.
 */
@Schema({
    collection: 'pcc_user_events',
    timestamps: false,
    versionKey: false,
    strict: 'throw',
})
export class PCCUserEventSchema {
    @Prop({ type: String, required: true, immutable: true })
    eventId!: string;

    @Prop({ type: String, required: true, immutable: true, index: true })
    aggregateId!: string;

    @Prop({ type: String, required: true, immutable: true })
    eventType!: string;

    @Prop({ type: Number, required: true, immutable: true, min: 1 })
    eventVersion!: number;

    @Prop({ type: Number, required: true, immutable: true, min: 1 })
    aggregateVersion!: number;

    @Prop({ type: String, required: true, immutable: true })
    actorId!: string;

    @Prop({ type: Date, required: true, immutable: true })
    occurredAt!: Date;

    @Prop({ type: MongooseSchema.Types.Mixed, required: true, immutable: true })
    payload!: Record<string, unknown>;
}

export const PCCUserEventSchemaFactory = SchemaFactory.createForClass(PCCUserEventSchema);
PCCUserEventSchemaFactory.index({ eventId: 1 }, { unique: true, name: 'uq_pcc_user_event_id' });
PCCUserEventSchemaFactory.index(
    { aggregateId: 1, aggregateVersion: 1 },
    { unique: true, name: 'uq_pcc_user_event_aggregate_version' },
);
PCCUserEventSchemaFactory.index({ aggregateId: 1, occurredAt: 1 }, { name: 'ix_pcc_user_event_timeline' });
