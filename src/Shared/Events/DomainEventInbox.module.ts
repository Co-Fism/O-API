import { Global, Module } from '@nestjs/common';
import { MongoDomainEventInboxService } from './MongoDomainEventInbox.service.js';
import { SharedMongoDomainEventInboxService } from '../EventAudit/Inbox/SharedMongoDomainEventInbox.service.js';

export const MONGO_DOMAIN_EVENT_INBOX = 'MONGO_DOMAIN_EVENT_INBOX';

@Global()
@Module({
  providers: [
    MongoDomainEventInboxService,
    SharedMongoDomainEventInboxService,
    { provide: MONGO_DOMAIN_EVENT_INBOX, useExisting: MongoDomainEventInboxService },
  ],
  exports: [MongoDomainEventInboxService, SharedMongoDomainEventInboxService, MONGO_DOMAIN_EVENT_INBOX],
})
export class DomainEventInboxModule {}
