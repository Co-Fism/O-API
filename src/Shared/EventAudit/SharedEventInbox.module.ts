import { Global, Module } from '@nestjs/common';
import { SharedMongoDomainEventInboxService } from './Inbox/SharedMongoDomainEventInbox.service.js';
import { SharedEventInboxWorkerRuntime } from './Inbox/SharedEventInboxWorkerRuntime.js';

/**
 * Domain-neutral Shared Inbox infrastructure.
 * Future domain modules can import this without depending on legacy adapters.
 * Worker runtime is lifecycle-ready but intentionally has no default consumers.
 */
@Global()
@Module({
  providers: [SharedMongoDomainEventInboxService, SharedEventInboxWorkerRuntime],
  exports: [SharedMongoDomainEventInboxService, SharedEventInboxWorkerRuntime],
})
export class SharedEventInboxModule {}
