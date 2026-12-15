import { Module, ServiceUnavailableException } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AddressController } from './Application/Controllers/Address.controller.js';
import { AddressAggregateController } from './Application/Controllers/AddressAggregate.controller.js';
import { AddressService } from './Application/Services/Address.service.js';
import { AddressAggregateApplicationService } from './Application/Services/AddressAggregateApplication.service.js';
import { AddressCountryPolicyRegistry } from './Domain/Policies/AddressCountryPolicyRegistry.js';
import { AddressCountryPolicyFileLoader } from './Infrastructure/Policies/AddressCountryPolicyFileLoader.js';
import { AddressSchema, AddressSchemaFactory } from './Infrastructure/Schemas/Address.schema.js';
import { AddressRepositoryImpl } from './Infrastructure/Repositories/Address.repository.impl.js';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { UserModule } from '../User/User.module.js';
import { AddressAggregatePersistenceSchema, AddressAggregatePersistenceSchemaFactory } from './Infrastructure/Schemas/AddressAggregatePersistence.schema.js';
import { AddressAggregateMongoRepository } from './Infrastructure/Repositories/AddressAggregateRepository.mongo.js';
import { MongoAddressUnitOfWork } from './Infrastructure/Transactions/MongoAddressUnitOfWork.js';
import { AddressEventAuditAdapter, registerAddressDomainEvents } from './Infrastructure/EventAudit/AddressEventAudit.adapter.js';
import type { AddressEventAuditPort } from './Application/Ports/AddressEventAudit.port.js';
import { DomainEventSchemaRegistry } from '../../Shared/EventAudit/Registry/DomainEventSchemaRegistry.js';
import { TransactionalEventAuditAppender } from '../../Shared/EventAudit/Operations/TransactionalEventAuditAppender.js';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AddressSchema.name, schema: AddressSchemaFactory },
      { name: AddressAggregatePersistenceSchema.name, schema: AddressAggregatePersistenceSchemaFactory },
    ]),
    AuthSharedModule,
    UserModule,
  ],
  controllers: [AddressController, AddressAggregateController],
  providers: [
    AddressService,
    AddressAggregateApplicationService,
    {
      provide: 'AddressSenderProfileCompletionEnabled',
      useFactory: (): boolean => {
        const configured = process.env.ADDRESS_SENDER_PROFILE_COMPLETION_ENABLED?.trim().toLowerCase();
        if (configured === undefined || configured === '') return true;
        if (['true', '1', 'yes'].includes(configured)) return true;
        if (['false', '0', 'no'].includes(configured)) return false;
        throw new Error('ADDRESS_SENDER_PROFILE_COMPLETION_ENABLED must be a boolean (true/false, 1/0, yes/no).');
      },
    },
    { provide: AddressCountryPolicyRegistry, useFactory: () => AddressCountryPolicyFileLoader.loadFromEnvironment() },
    { provide: 'IAddressRepository', useClass: AddressRepositoryImpl },
    { provide: 'AddressAggregateRepositoryPort', useClass: AddressAggregateMongoRepository },
    { provide: 'AddressUnitOfWorkPort', useClass: MongoAddressUnitOfWork },
    {
      provide: 'AddressEventAuditPort',
      useFactory: (
        appender?: TransactionalEventAuditAppender,
        registry?: DomainEventSchemaRegistry,
      ): AddressEventAuditPort => {
        if (!appender || !registry) {
          return {
            async append() {
              throw new ServiceUnavailableException('ADDRESS_EVENT_AUDIT_UNAVAILABLE');
            },
          };
        }
        registerAddressDomainEvents(registry, {
          policyId: 'address-domain-events',
          policyVersion: 1,
          mode: 'PERMANENT',
          retentionScore: '100',
          legalHold: false,
        });
        return new AddressEventAuditAdapter(appender);
      },
      inject: [
        { token: TransactionalEventAuditAppender, optional: true },
        { token: DomainEventSchemaRegistry, optional: true },
      ],
    },
  ],
  exports: [AddressAggregateApplicationService, AddressCountryPolicyRegistry],
})
export class AddressModule {}
