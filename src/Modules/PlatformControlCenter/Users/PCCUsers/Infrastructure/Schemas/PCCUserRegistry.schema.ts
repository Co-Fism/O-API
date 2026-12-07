import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type PCCUserRegistryDocument = HydratedDocument<PCCUserRegistrySchema>;

/**
 * PCC-owned control-plane projection for a User identity.
 *
 * Installation capabilities (PCC N/B/E) deliberately do not belong here.
 * User role, level, account status, permissions and scopes will be migrated
 * into dedicated PCC governance records in a coordinated authorization cutover.
 */
@Schema({
    collection: 'pcc_user_registry',
    timestamps: true,
    versionKey: false,
    strict: 'throw',
})
export class PCCUserRegistrySchema {
    @Prop({ type: String, required: true, immutable: true, trim: true })
    userId!: string;

    @Prop({ type: Number, required: true, default: 1, min: 1 })
    schemaVersion!: number;

    @Prop({ type: Number, required: true, default: 1, min: 1 })
    revision!: number;

    @Prop({ type: String, required: true, default: 'REGISTERED', enum: ['REGISTERED', 'MIGRATION_REQUIRED'] })
    provisioningState!: string;

    @Prop({ type: String, required: true })
    lastEventId!: string;

    createdAt!: Date;
    updatedAt!: Date;
}

export const PCCUserRegistrySchemaFactory = SchemaFactory.createForClass(PCCUserRegistrySchema);
PCCUserRegistrySchemaFactory.index({ userId: 1 }, { unique: true, name: 'uq_pcc_user_registry_user_id' });
PCCUserRegistrySchemaFactory.index({ provisioningState: 1 }, { name: 'ix_pcc_user_registry_state' });
