import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';
import { MasterProductCreatorRole } from '../../Domain/Entities/MasterProduct.props.js';

type MasterProductDocument = HydratedDocument<MasterProductSchema>;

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

    @Prop({ type: String, default: null, trim: true, maxlength: 120 })
    model!: string | null;

    @Prop({ type: String, enum: MasterProductStatus, default: MasterProductStatus.ACTIVE, index: true })
    status!: MasterProductStatus;

    @Prop({ type: String, required: true, trim: true })
    createdByActorId!: string;

    @Prop({ type: String, required: true, enum: ['ADMIN', 'DEVELOPER'] })
    createdByRole!: MasterProductCreatorRole;

    createdAt?: Date;
    updatedAt?: Date;
}

const MasterProductSchemaFactory = SchemaFactory.createForClass(MasterProductSchema);
MasterProductSchemaFactory.index({ categoryId: 1, status: 1, createdAt: -1 });
MasterProductSchemaFactory.index({ brand: 1, model: 1, status: 1 });

export { MasterProductDocument, MasterProductSchema, MasterProductSchemaFactory };
