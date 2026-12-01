import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { UserRole } from '../../Domain/Enums/Role.enum.js';
import { UserStatus } from '../../Domain/Enums/Status.enum.js';
import { CustomerLevel } from '../../Domain/Enums/CustomerLevel.enum.js';
import { SellerLevel } from '../../Domain/Enums/SellerLevel.enum.js';
import { AdminLevel } from '../../Domain/Enums/AdminLevel.enum.js';
import { DeveloperLevel } from '../../Domain/Enums/DeveloperLevel.enum.js';

// type
type UserDocument = HydratedDocument<UserSchema>;

// schema
@Schema({ timestamps: true, collection: 'users' })
class UserSchema {
    // prop
    @Prop({ type: String, required: true, trim: true })
    fullName!: string;

    // prop
    @Prop({ type: String, required: false, unique: true })
    username?: string;

    // prop
    @Prop({ type: String, required: false, unique: true })
    email?: string;

    // prop
    @Prop({ type: String, required: false })
    password?: string;

    // prop
    @Prop({ type: String, required: false, trim: true })
    phoneNumber?: string;

    // prop
    @Prop({ type: String, enum: UserRole, default: UserRole.USER })
    role!: UserRole;

    // prop
    @Prop({ type: String, enum: UserStatus, default: UserStatus.PENDING })
    status!: UserStatus;

    @Prop({ type: String, enum: CustomerLevel, default: null })
    customerLevel?: CustomerLevel;

    @Prop({ type: String, enum: SellerLevel, default: null })
    sellerLevel?: SellerLevel;

    @Prop({ type: String, enum: AdminLevel, default: null })
    adminLevel?: AdminLevel;
    @Prop({ type: String, enum: DeveloperLevel, default: null })
    developerLevel?: DeveloperLevel;
    // prop
    createdAt!: Date;

    // prop
    updatedAt!: Date;
}

// factory
const UserSchemaFactory = SchemaFactory.createForClass(UserSchema);
UserSchemaFactory.index(
    { username: 1 },
    { unique: true, partialFilterExpression: { username: { $type: 'string' } } }
);

UserSchemaFactory.index(
    { email: 1 },
    { unique: true, partialFilterExpression: { email: { $type: 'string' } } }
);

UserSchemaFactory.index(
    { phoneNumber: 1 },
    { unique: true, partialFilterExpression: { phoneNumber: { $type: 'string' } } }
);
export { type UserDocument, UserSchemaFactory, UserSchema }