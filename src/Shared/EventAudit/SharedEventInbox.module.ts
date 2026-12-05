import { Global, Module } from '@nestjs/common';
import { SharedMongoDomainEventInboxService } from './Inbox/SharedMongoDomainEventInbox.service.js';

/**
 * Domain-neutral Shared Inbox infrastructure.
 *
 * Future domain modules may import this module directly without depending on
 * the legacy Shared/Events compatibility module or its receipt collection.
 */
@Global()
@Module({
  providers: [SharedMongoDomainEventInboxService],
  exports: [SharedMongoDomainEventInboxService],
})
export class SharedEventInboxModule {}
