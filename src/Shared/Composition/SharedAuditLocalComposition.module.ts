import { DynamicModule, Global, Injectable, Module, OnModuleInit } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { SharedAuditModule } from '../EventAudit/SharedAudit.module.js';
import { StaticAuditKeyring } from '../EventAudit/Persistence/AuditKeyProvider.js';
import { MongoAppendOnlyAuditStore } from '../EventAudit/Persistence/MongoAppendOnlyAuditStore.js';
import { MongoDomainEventOutboxStore } from '../EventAudit/Persistence/MongoDomainEventOutboxStore.js';
import { DomainEventSchemaRegistry } from '../EventAudit/Registry/DomainEventSchemaRegistry.js';
import { TransactionalEventAuditAppender } from '../EventAudit/Operations/TransactionalEventAuditAppender.js';

@Injectable()
class SharedAuditLocalIndexesLifecycle implements OnModuleInit {
  constructor(
    private readonly outbox: MongoDomainEventOutboxStore,
    private readonly audit: MongoAppendOnlyAuditStore,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.outbox.ensureIndexes();
    await this.audit.ensureIndexes();
  }
}

/**
 * Local-only shared audit composition. It uses a stable, explicitly configured
 * HMAC key so local audit chains survive process restarts. Production is
 * intentionally restricted to the AWS/KMS composition.
 */
@Global()
@Module({})
export class SharedAuditLocalCompositionModule {
  static registerFromEnvironment(env: NodeJS.ProcessEnv = process.env): DynamicModule {
    if (env.NODE_ENV === 'production') {
      throw new Error('SHARED_AUDIT_LOCAL_COMPOSITION_FORBIDDEN_IN_PRODUCTION');
    }
    const keyHex = env.SHARED_AUDIT_HMAC_KEY?.trim() ?? '';
    if (!/^[a-fA-F0-9]{64}$/.test(keyHex)) {
      throw new TypeError('SHARED_AUDIT_HMAC_KEY_MUST_BE_64_HEX_CHARACTERS');
    }
    const auditModule = SharedAuditModule.register(
      new StaticAuditKeyring('local-shared-audit-v1', {
        'local-shared-audit-v1': Buffer.from(keyHex, 'hex'),
      }),
    );
    return {
      module: SharedAuditLocalCompositionModule,
      imports: [auditModule],
      providers: [
        DomainEventSchemaRegistry,
        MongoDomainEventOutboxStore,
        {
          provide: TransactionalEventAuditAppender,
          useFactory: (
            registry: DomainEventSchemaRegistry,
            outbox: MongoDomainEventOutboxStore,
            audit: MongoAppendOnlyAuditStore,
          ) => new TransactionalEventAuditAppender(registry, outbox, audit),
          inject: [DomainEventSchemaRegistry, MongoDomainEventOutboxStore, MongoAppendOnlyAuditStore],
        },
        SharedAuditLocalIndexesLifecycle,
      ],
      exports: [
        DomainEventSchemaRegistry,
        MongoDomainEventOutboxStore,
        TransactionalEventAuditAppender,
        SharedAuditModule,
      ],
    };
  }
}
