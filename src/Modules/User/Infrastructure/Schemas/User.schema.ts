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
    @Prop({ type: String, required: false })
    username?: string;

    // prop
    @Prop({ type: String, required: false })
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

    // Durable saga marker: a newly inserted identity is not considered PCC-governed
    // until the PCC profile + registry transaction has committed.
    @Prop({ type: String, enum: ['PENDING', 'PROCESSING', 'READY'], default: 'PENDING' })
    pccProvisioningState!: 'PENDING' | 'PROCESSING' | 'READY';

    // Immutable initial lifecycle snapshot: retries must not fingerprint a later
    // mutable User.status value as a different registration command.
    @Prop({ type: String, enum: UserStatus, immutable: true })
    pccProvisioningInitialUserStatus?: UserStatus;

    @Prop({ type: Number, min: 0, default: 0 })
    pccProvisioningAttempts!: number;

    @Prop({ type: Date, default: () => new Date(0) })
    pccProvisioningNextAttemptAt!: Date;

    @Prop({ type: Date, default: null })
    pccProvisioningLeaseUntil?: Date | null;

    @Prop({ type: String, default: null })
    pccProvisioningLeaseId?: string | null;

    @Prop({ type: String, default: null, maxlength: 100 })
    pccProvisioningLastErrorCode?: string | null;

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

UserSchemaFactory.index(
    { pccProvisioningState: 1, pccProvisioningNextAttemptAt: 1, createdAt: 1 },
    { name: 'ix_user_pcc_provisioning_pending' },
);
UserSchemaFactory.index(
    { pccProvisioningState: 1, pccProvisioningLeaseUntil: 1 },
    { name: 'ix_user_pcc_provisioning_lease' },
);
export { type UserDocument, UserSchemaFactory, UserSchema }