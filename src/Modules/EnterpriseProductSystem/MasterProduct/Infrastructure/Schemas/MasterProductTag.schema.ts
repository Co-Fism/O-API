import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MasterProductTagDocument = HydratedDocument<MasterProductTagSchema>;

@Schema({ timestamps: true, collection: 'master_product_tags' })
export class MasterProductTagSchema {
    @Prop({ type: String, required: true, trim: true, maxlength: 80 })
    name!: string;

    @Prop({ type: String, required: true, lowercase: true, trim: true, maxlength: 96 })
    slug!: string;

    @Prop({ type: String, default: '', maxlength: 500 })
    description!: string;

    @Prop({ type: String, default: null, trim: true, maxlength: 32 })
    color!: string | null;

    @Prop({ type: String, default: 'general', lowercase: true, trim: true, maxlength: 64, index: true })
    group!: string;

    @Prop({ type: Boolean, default: true, index: true })
    isActive!: boolean;

    @Prop({ type: String, required: true, trim: true })
    createdBy!: string;

    createdAt?: Date;
    updatedAt?: Date;
}

export const MasterProductTagSchemaFactory = SchemaFactory.createForClass(MasterProductTagSchema);
MasterProductTagSchemaFactory.index({ slug: 1 }, { unique: true });
MasterProductTagSchemaFactory.index({ group: 1, isActive: 1, name: 1 });
MasterProductTagSchemaFactory.index({ group: 1, name: 1 });
MasterProductTagSchemaFactory.index({ name: 'text', description: 'text', slug: 'text' });
