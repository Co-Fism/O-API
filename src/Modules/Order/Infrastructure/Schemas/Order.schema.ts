import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { OrderStatus } from '../../Domain/Enums/OrderStatus.enum.js';

@Schema({ _id: false })
class OrderIdentitySnapshotSchema {
    @Prop({ type: String, required: true }) fullName!: string;
    @Prop({ type: String, required: true }) phone!: string;
    @Prop({ type: Boolean, required: true, default: false }) sameAsBuyer?: boolean;
}

@Schema({ _id: false })
export class ShippingAddressSchema {
    // Legacy display fields remain readable for historical orders.
    @Prop({ type: String, required: false, default: null }) province!: string | null;
    @Prop({ type: String, required: false, default: null }) city!: string | null;
    @Prop({ type: String, required: false, default: null }) street!: string | null;
    @Prop({ type: String, required: false, default: null }) postalCode!: string | null;
    @Prop({ type: String, required: true }) receiverName!: string;
    @Prop({ type: String, required: true }) receiverPhone!: string;

    // Complete immutable Address aggregate snapshot for all new orders.
    @Prop({ type: String, required: false }) countryCode?: string;
    @Prop({ type: String, required: false }) district?: string | null;
    @Prop({ type: String, required: false }) region?: string | null;
    @Prop({ type: String, required: false }) addressLine?: string;
    @Prop({ type: String, required: false }) alley?: string | null;
    @Prop({ type: String, required: false }) plaque?: string | null;
    @Prop({ type: String, required: false }) unit?: string | null;
    @Prop({ type: String, required: false }) buildingName?: string | null;
    @Prop({ type: String, required: false }) deliveryInstructions?: string | null;
    @Prop({ type: SchemaFactory.createForClass(OrderIdentitySnapshotSchema), required: false }) buyer?: OrderIdentitySnapshotSchema;
    @Prop({ type: SchemaFactory.createForClass(OrderIdentitySnapshotSchema), required: false }) recipient?: OrderIdentitySnapshotSchema;
}

@Schema({ _id: false })
class OrderItemSchema {
    @Prop({ type: String, required: true }) productId!: string;
    @Prop({ type: String, required: true }) title!: string;
    @Prop({ type: Number, required: true }) price!: number;
    @Prop({ type: Number, required: true, min: 1 }) quantity!: number;
}

type OrderDocument = HydratedDocument<OrderSchema>;

@Schema({ timestamps: true, collection: 'orders' })
class OrderSchema {
    @Prop({ type: String, required: true, index: true }) userId!: string;
    @Prop({ type: [SchemaFactory.createForClass(OrderItemSchema)], required: true }) items!: OrderItemSchema[];
    @Prop({ type: Number, required: true }) totalPrice!: number;
    @Prop({ type: String, required: true }) addressId!: string;
    @Prop({ type: SchemaFactory.createForClass(ShippingAddressSchema), required: true }) shippingAddress!: ShippingAddressSchema;
    @Prop({ type: String, enum: OrderStatus, default: OrderStatus.PENDING }) status!: OrderStatus;
    @Prop({ type: String, default: null }) paymentAuthority!: string | null;
    createdAt?: Date;
    updatedAt?: Date;
}
const OrderSchemaFactory = SchemaFactory.createForClass(OrderSchema);
export { OrderItemSchema, OrderSchemaFactory, OrderSchema, OrderDocument };