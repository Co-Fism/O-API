import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserController } from './Application/Controllers/User.controller.js';
import { UserService } from './Application/Services/User.service.js';
import { PCCUserProvisioningReconciliationService } from './Application/Services/PCCUserProvisioningReconciliation.service.js';
import { UserSchema, UserSchemaFactory } from './Infrastructure/Schemas/User.schema.js';
import { UserRepositoryImpl } from './Infrastructure/Repositories/User.repsitory.impl.js';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { RedisModule } from '../../Shared/Redis/Redis.module.js';
import { NotificationModule } from '../Notification/Notification.module.js';
import { PCCUsersModule } from '../PlatformControlCenter/Users/PCCUsers/PCCUsers.module.js';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: UserSchema.name, schema: UserSchemaFactory }]),
    AuthSharedModule,
    RedisModule,
    NotificationModule,
    PCCUsersModule,
  ],
  controllers: [UserController],
  providers: [
    UserService,
    PCCUserProvisioningReconciliationService,
    { provide: 'IUserRepository', useClass: UserRepositoryImpl },
  ],
  exports: [UserService, 'IUserRepository', PCCUsersModule],
})
export class UserModule {}
