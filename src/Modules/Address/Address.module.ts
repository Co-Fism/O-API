import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AddressController } from './Application/Controllers/Address.controller.js';
import { AddressService } from './Application/Services/Address.service.js';
import { AddressSchema, AddressSchemaFactory } from './Infrastructure/Schemas/Address.schema.js';
import { AddressRepositoryImpl } from './Infrastructure/Repositories/Address.repository.impl.js';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { UserModule } from '../User/User.module.js';
import { AddressAggregatePersistenceSchema, AddressAggregatePersistenceSchemaFactory } from './Infrastructure/Schemas/AddressAggregatePersistence.schema.js';
import { AddressAggregateMongoRepository } from './Infrastructure/Repositories/AddressAggregateRepository.mongo.js';
import { MongoAddressUnitOfWork } from './Infrastructure/Transactions/MongoAddressUnitOfWork.js';

@Module({
    imports: [
        MongooseModule.forFeature([
            { name: AddressSchema.name, schema: AddressSchemaFactory },
            { name: AddressAggregatePersistenceSchema.name, schema: AddressAggregatePersistenceSchemaFactory },
        ]),
        AuthSharedModule,
        UserModule,
    ],
    controllers: [AddressController],
    providers: [
        AddressService,
        { provide: 'IAddressRepository', useClass: AddressRepositoryImpl },
        { provide: 'AddressAggregateRepositoryPort', useClass: AddressAggregateMongoRepository },
        { provide: 'AddressUnitOfWorkPort', useClass: MongoAddressUnitOfWork },
    ],
    exports: ['IAddressRepository', 'AddressAggregateRepositoryPort', 'AddressUnitOfWorkPort']
})
export class AddressModule {}