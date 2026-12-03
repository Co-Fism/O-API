import { Global, Module } from '@nestjs/common';
import { MongoDomainEventInboxService } from './MongoDomainEventInbox.service.js';

@Global()
@Module({
  providers: [MongoDomainEventInboxService],
  exports: [MongoDomainEventInboxService],
})
export class DomainEventInboxModule {}
