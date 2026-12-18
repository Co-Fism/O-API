import { Module, ServiceUnavailableException } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AddressAggregateController } from './Application/Controllers/AddressAggregate.controller.js';
import { AddressAggregateApplicationService } from './Application/Services/AddressAggregateApplication.service.js';
import { AddressCountryPolicyRegistry } from './Domain/Policies/AddressCountryPolicyRegistry.js';
import { AddressCountryPolicyFileLoader } from './Infrastructure/Policies/AddressCountryPolicyFileLoader.js';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { UserModule } from '../User/User.module.js';
import { AddressAggregatePersistenceSchema, AddressAggregatePersistenceSchemaFactory } from './Infrastructure/Schemas/AddressAggregatePersistence.schema.js';
import { AddressAggregateMongoRepository } from './Infrastructure/Repositories/AddressAggregateRepository.mongo.js';
import { MongoAddressUnitOfWork } from './Infrastructure/Transactions/MongoAddressUnitOfWork.js';
import { AddressEventAuditAdapter, registerAddressDomainEvents } from './Infrastructure/EventAudit/AddressEventAudit.adapter.js';
import { AddressPolicyLifecycleAuditPublisher, registerAddressPolicyLifecycleEvent } from './Infrastructure/EventAudit/AddressPolicyLifecycleAuditPublisher.js';
import type { AddressEventAuditPort } from './Application/Ports/AddressEventAudit.port.js';
import { DomainEventSchemaRegistry } from '../../Shared/EventAudit/Registry/DomainEventSchemaRegistry.js';
import { TransactionalEventAuditAppender } from '../../Shared/EventAudit/Operations/TransactionalEventAuditAppender.js';
import { loadAddressSenderProfileCompletionEnabled } from './Infrastructure/Configuration/AddressSenderProfileCompletion.config.js';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AddressAggregatePersistenceSchema.name, schema: AddressAggregatePersistenceSchemaFactory },
    ]),
    AuthSharedModule,
    UserModule,
  ],
  controllers: [AddressAggregateController],
  providers: [
    AddressAggregateApplicationService,
    AddressPolicyLifecycleAuditPublisher,
    {
      provide: 'AddressSenderProfileCompletionEnabled',
      useFactory: loadAddressSenderProfileCompletionEnabled,
    },
    { provide: AddressCountryPolicyRegistry, useFactory: () => AddressCountryPolicyFileLoader.loadFromEnvironment() },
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
        registerAddressPolicyLifecycleEvent(registry);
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
