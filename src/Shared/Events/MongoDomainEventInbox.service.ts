import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import type { InboxConsumerPolicy } from '../EventAudit/Contracts/InboxConsumerPolicy.js';
import { MongoDomainEventInboxStore } from '../EventAudit/Persistence/MongoDomainEventInboxStore.js';
import type { InboxEventEnvelope } from '../EventAudit/Persistence/InboxPersistencePort.js';
import { InboxConsumerPolicyRegistry } from '../EventAudit/Registry/InboxConsumerPolicyRegistry.js';

export interface DurableDomainEventEnvelope extends InboxEventEnvelope {}

export type DomainEventInboxResult = 'PROCESSED' | 'DUPLICATE';

/**
 * Backward-compatible Nest facade over the shared transactional Inbox.
 *
 * Consumers should register a versioned retention/admission policy during
 * module composition. Unregistered legacy consumers use a conservative
 * permanent-receipt policy with bounded payload size and ingress quotas.
 */
@Injectable()
export class MongoDomainEventInboxService implements OnModuleInit {
  private readonly store: MongoDomainEventInboxStore;
  private readonly policies = new InboxConsumerPolicyRegistry();

  constructor(@InjectConnection() private readonly connection: Connection) {
    this.store = new MongoDomainEventInboxStore(this.connection);
  }

  async onModuleInit(): Promise<void> {
    await this.store.ensureIndexes();
  }

  registerConsumerPolicy(consumerName: string, policy: InboxConsumerPolicy): void {
    this.policies.register(consumerName, policy);
  }

  async consume(
    consumerName: string,
    event: DurableDomainEventEnvelope,
    applyLocalEffects: (session: ClientSession) => Promise<void>,
  ): Promise<DomainEventInboxResult> {
    return this.store.consume(consumerName, event, this.policies.resolve(consumerName), applyLocalEffects);
  }

  async purgeExpiredProcessed(options?: { now?: Date; limit?: number; consumerName?: string }): Promise<number> {
    return this.store.purgeExpiredProcessed(options);
  }
}
