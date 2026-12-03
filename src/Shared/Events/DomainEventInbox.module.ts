import { Global, Module } from '@nestjs/common';
import { MongoDomainEventInboxService } from './MongoDomainEventInbox.service.js';

export const MONGO_DOMAIN_EVENT_INBOX = 'MONGO_DOMAIN_EVENT_INBOX';

@Global()
@Module({
  providers: [
    MongoDomainEventInboxService,
    { provide: MONGO_DOMAIN_EVENT_INBOX, useExisting: MongoDomainEventInboxService },
  ],
  exports: [MongoDomainEventInboxService, MONGO_DOMAIN_EVENT_INBOX],
})
export class DomainEventInboxModule {}
