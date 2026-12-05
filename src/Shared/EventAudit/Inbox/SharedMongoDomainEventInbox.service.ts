import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import type { InboxConsumerPolicy } from '../Contracts/InboxConsumerPolicy.js';
import type { InboxEventEnvelope, InboxConsumeResult } from '../Persistence/InboxPersistencePort.js';
import { MongoDomainEventInboxStore } from '../Persistence/MongoDomainEventInboxStore.js';
import { InboxConsumerPolicyRegistry } from '../Registry/InboxConsumerPolicyRegistry.js';

/**
 * Shared Inbox entry point. The old DomainEventInboxService remains available
 * during migration; consumers opt into this service only after their receipt
 * history has been reconciled.
 */
@Injectable()
export class SharedMongoDomainEventInboxService implements OnModuleInit {
  private readonly store: MongoDomainEventInboxStore;
  private readonly policies = new InboxConsumerPolicyRegistry();

  constructor(@InjectConnection() connection: Connection) {
    this.store = new MongoDomainEventInboxStore(connection);
  }

  async onModuleInit(): Promise<void> {
    await this.store.ensureIndexes();
  }

  registerConsumerPolicy(consumerName: string, policy: InboxConsumerPolicy): void {
    this.policies.register(consumerName, policy);
  }

  consume(
    consumerName: string,
    event: InboxEventEnvelope,
    applyLocalEffects: (session: ClientSession) => Promise<void>,
  ): Promise<InboxConsumeResult> {
    return this.store.consume(consumerName, event, this.policies.resolve(consumerName), applyLocalEffects);
  }

  purgeExpiredProcessed(options?: { limit?: number; consumerName?: string }): Promise<number> {
    return this.store.purgeExpiredProcessed(options);
  }

  transitionConsumerCutover(input: import('../Persistence/InboxConsumerCutoverGate.js').InboxCutoverTransition) {
    return this.store.cutoverGate.transition(input);
  }

  getConsumerCutoverState(consumerName: string) {
    return this.store.cutoverGate.getState(consumerName);
  }
}
