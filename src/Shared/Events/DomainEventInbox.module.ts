import { Global, Module } from '@nestjs/common';
import { MongoDomainEventInboxService } from './MongoDomainEventInbox.service.js';
import { MONGO_DOMAIN_EVENT_INBOX } from './inbox.tokens.js';
import { SharedEventInboxModule } from '../EventAudit/SharedEventInbox.module.js';

export { MONGO_DOMAIN_EVENT_INBOX } from './inbox.tokens.js';

@Global()
@Module({
  imports: [SharedEventInboxModule],
  providers: [
    MongoDomainEventInboxService,
    { provide: MONGO_DOMAIN_EVENT_INBOX, useExisting: MongoDomainEventInboxService },
  ],
  exports: [MongoDomainEventInboxService, MONGO_DOMAIN_EVENT_INBOX, SharedEventInboxModule],
})
export class DomainEventInboxModule {}
