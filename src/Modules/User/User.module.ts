import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserController } from './Application/Controllers/User.controller.js';
import { UserService } from './Application/Services/User.service.js';
import { UserSchema, UserSchemaFactory } from './Infrastructure/Schemas/User.schema.js';
import { UserRepositoryImpl } from './Infrastructure/Repositories/User.repsitory.impl.js';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { NotificationModule } from '../Notification/Notification.module.js';
import { SellerApplicationController } from './SellerApplication/Application/Controllers/SellerApplication.controller.js';
import { SellerApplicationService } from './SellerApplication/Application/Services/SellerApplication.service.js';
import { SellerApplicationSchema, SellerApplicationSchemaFactory } from './SellerApplication/Infrastructure/Schemas/SellerApplication.schema.js';
@Module({
    
    imports: [
        MongooseModule.forFeature([
            { name: UserSchema.name, schema: UserSchemaFactory },
            { name: SellerApplicationSchema.name, schema: SellerApplicationSchemaFactory },
        ]),
          AuthSharedModule,
          NotificationModule,
    ],
    
    controllers: [UserController, SellerApplicationController],
    providers: [
        UserService,
        SellerApplicationService,
        {
            provide: 'IUserRepository',
            useClass: UserRepositoryImpl,
        },
    ],
    exports: [UserService,'IUserRepository'],
})
export class UserModule {}