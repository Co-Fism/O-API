import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';
import { MasterProductCreatorRole } from '../../Domain/Enums/MasterProductCreatorRole.enum.js';
import { MasterProductIdentifierType } from '../../Domain/Enums/MasterProductIdentifierType.enum.js';

type MasterProductDocument = HydratedDocument<MasterProductSchema>;

@Schema({ _id: false })
class MasterProductIdentifierSchema {
    @Prop({ type: String, required: true, enum: Object.values(MasterProductIdentifierType) })
    type!: MasterProductIdentifierType;
    @Prop({ type: String, required: true, trim: true, maxlength: 128 })
    value!: string;
    @Prop({ type: String, default: null, trim: true })
    issuer!: string | null;
}
const MasterProductIdentifierSchemaFactory = SchemaFactory.createForClass(MasterProductIdentifierSchema);

@Schema({ timestamps: true, collection: 'master_products' })
class MasterProductSchema {
    @Prop({ type: String, required: true, trim: true, maxlength: 200 })
    title!: string;
    @Prop({ type: String, default: '', maxlength: 10000 })
    description!: string;
    @Prop({ type: String, required: true, trim: true, index: true })
    categoryId!: string;
    @Prop({ type: String, default: null, trim: true, maxlength: 120 })
    brand!: string | null;
    @Prop({ type: String, default: null, lowercase: true, trim: true, index: true })
    brandNormalized!: string | null;
    @Prop({ type: String, default: null, trim: true, maxlength: 120 })
    model!: string | null;
    @Prop({ type: String, default: null, lowercase: true, trim: true, index: true })
    modelNormalized!: string | null;
    @Prop({ type: String, default: null, trim: true, maxlength: 120 })
    series!: string | null;
    @Prop({ type: String, default: null, lowercase: true, trim: true, index: true })
    seriesNormalized!: string | null;
    @Prop({ type: String, default: null, trim: true, maxlength: 120 })
    manufacturerPartNumber!: string | null;
    @Prop({ type: [MasterProductIdentifierSchemaFactory], default: [] })
    identifiers!: MasterProductIdentifierSchema[];
    @Prop({ type: [{ type: String, lowercase: true, trim: true }], default: [], index: true })
    tagIds!: string[];
    @Prop({ type: Date, default: null })
    expiresAt!: Date | null;
    @Prop({ type: String, enum: MasterProductStatus, default: MasterProductStatus.ACTIVE, index: true })
    status!: MasterProductStatus;
    @Prop({ type: String, required: true, trim: true })
    createdByActorId!: string;
    @Prop({ type: String, required: true, enum: Object.values(MasterProductCreatorRole) })
    createdByRole!: MasterProductCreatorRole;
    createdAt?: Date;
    updatedAt?: Date;
}
const MasterProductSchemaFactory = SchemaFactory.createForClass(MasterProductSchema);
MasterProductSchemaFactory.index({ categoryId: 1, status: 1, createdAt: -1 });
MasterProductSchemaFactory.index({ status: 1, updatedAt: -1, _id: -1 });
MasterProductSchemaFactory.index({ createdAt: -1, _id: -1 });
MasterProductSchemaFactory.index({ updatedAt: -1, _id: -1 });
MasterProductSchemaFactory.index({ title: 1, _id: 1 });
MasterProductSchemaFactory.index({ brand: 1, _id: 1 });
MasterProductSchemaFactory.index({ status: 1, _id: 1 });
MasterProductSchemaFactory.index({ tagIds: 1, status: 1, createdAt: -1 });
MasterProductSchemaFactory.index({ title: 'text', description: 'text', brand: 'text', model: 'text', series: 'text', manufacturerPartNumber: 'text' });
MasterProductSchemaFactory.index({ brandNormalized: 1, modelNormalized: 1, status: 1 });
MasterProductSchemaFactory.index({ seriesNormalized: 1, status: 1, createdAt: -1 });
MasterProductSchemaFactory.index({ 'identifiers.type': 1, 'identifiers.value': 1 }, { sparse: true });

export { MasterProductDocument, MasterProductSchema, MasterProductSchemaFactory };
