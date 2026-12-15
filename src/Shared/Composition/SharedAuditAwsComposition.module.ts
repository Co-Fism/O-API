import { DynamicModule, Global, Inject, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { hostname } from 'node:os';
import { AwsModule, type AwsModuleOptions, AwsKmsService, AwsS3Service } from '../Aws/index.js';
import { createAwsKmsAuditCryptoProvider, createAwsS3AuditCheckpointAdapters } from '../EventAudit/index.js';
import { SharedAuditModule } from '../EventAudit/SharedAudit.module.js';
import { AuditCheckpointDeliveryWorker } from '../EventAudit/Operations/AuditCheckpointDeliveryWorker.js';
import { MongoAuditCheckpointOutbox } from '../EventAudit/Persistence/MongoAuditCheckpointOutbox.js';
import { MongoAppendOnlyAuditStore } from '../EventAudit/Persistence/MongoAppendOnlyAuditStore.js';
import { MongoDomainEventOutboxStore } from '../EventAudit/Persistence/MongoDomainEventOutboxStore.js';
import { DomainEventSchemaRegistry } from '../EventAudit/Registry/DomainEventSchemaRegistry.js';
import { TransactionalEventAuditAppender } from '../EventAudit/Operations/TransactionalEventAuditAppender.js';
import { getConnectionToken } from '@nestjs/mongoose';

export interface SharedAuditAwsCompositionOptions {
  aws: AwsModuleOptions;
  audit: {
    activeKeyArn: string;
    verificationKeyArns: readonly string[];
    bucket: string;
    retentionDays: number;
    prefix?: string;
    workerId: string;
  };
}

export function parseSharedAuditAwsEnvironment(env: NodeJS.ProcessEnv = process.env): SharedAuditAwsCompositionOptions | null {
  if (env.AUDIT_AWS_ENABLED?.toLowerCase() !== 'true') return null;
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new TypeError(`AUDIT_AWS_CONFIGURATION_MISSING_${name}`);
    return value;
  };
  const mode = env.AUDIT_AWS_MODE?.trim() || (env.NODE_ENV === 'production' ? 'aws' : 'localstack');
  if (mode !== 'aws' && mode !== 'localstack') throw new TypeError('AUDIT_AWS_MODE_INVALID');
  const region = required('AWS_REGION');
  const activeKeyArn = required('AUDIT_AWS_KMS_ACTIVE_KEY_ARN');
  const verificationKeyArns = required('AUDIT_AWS_KMS_VERIFICATION_KEY_ARNS').split(',').map(value => value.trim()).filter(Boolean);
  const bucket = required('AUDIT_AWS_S3_BUCKET');
  const retentionDays = Number(env.AUDIT_AWS_S3_RETENTION_DAYS ?? '3650');
  if (!verificationKeyArns.includes(activeKeyArn)) throw new TypeError('AUDIT_AWS_ACTIVE_KEY_MUST_BE_VERIFIABLE');
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 36500) {
    throw new TypeError('AUDIT_AWS_RETENTION_DAYS_INVALID');
  }
  if (env.NODE_ENV === 'production' && mode !== 'aws') throw new TypeError('AWS_LOCALSTACK_PRODUCTION_FORBIDDEN');
  const endpoint = env.AWS_ENDPOINT?.trim();
  if (mode === 'aws' && endpoint) throw new TypeError('AWS_CUSTOM_ENDPOINT_FORBIDDEN');
  if (mode === 'localstack' && !endpoint) throw new TypeError('AWS_LOCALSTACK_ENDPOINT_REQUIRED');
  const workerId = env.AUDIT_CHECKPOINT_WORKER_ID?.trim() || `oapi-audit-${hostname()}-${process.pid}`;
  return {
    aws: { mode, region, ...(endpoint ? { endpoint } : {}) },
    audit: {
      activeKeyArn,
      verificationKeyArns,
      bucket,
      retentionDays,
      ...(env.AUDIT_AWS_S3_PREFIX?.trim() ? { prefix: env.AUDIT_AWS_S3_PREFIX.trim() } : {}),
      workerId,
    },
  };
}

@Injectable()
class AuditCheckpointWorkerLifecycle implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditCheckpointWorkerLifecycle.name);
  private readonly controller = new AbortController();
  private runPromise?: Promise<void>;
  private state: 'STARTING' | 'RUNNING' | 'STOPPING' | 'STOPPED' | 'FAILED' = 'STARTING';
  private failureCode: string | null = null;

  getStatus(): Readonly<{ state: 'STARTING' | 'RUNNING' | 'STOPPING' | 'STOPPED' | 'FAILED'; failureCode: string | null }> {
    return Object.freeze({ state: this.state, failureCode: this.failureCode });
  }

  constructor(
    @Inject(MongoAuditCheckpointOutbox) private readonly outbox: MongoAuditCheckpointOutbox,
    @Inject(AuditCheckpointDeliveryWorker) private readonly worker: AuditCheckpointDeliveryWorker,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.outbox.ensureIndexes();
    this.state = 'RUNNING';
    this.runPromise = this.worker.run(this.controller.signal).then(() => {
      if (!this.controller.signal.aborted) {
        this.state = 'FAILED';
        this.failureCode = 'AUDIT_CHECKPOINT_WORKER_EXITED_UNEXPECTEDLY';
        this.logger.error(this.failureCode);
      }
    }).catch(error => {
      this.state = 'FAILED';
      const candidate = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
      this.failureCode = typeof candidate === 'string' && /^[A-Z0-9_.-]{1,100}$/.test(candidate)
        ? candidate : 'AUDIT_CHECKPOINT_WORKER_TERMINATED';
      this.logger.error(`Audit checkpoint worker failed: ${this.failureCode}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.state = 'STOPPING';
    this.controller.abort();
    await this.runPromise;
    if (this.getStatus().state !== 'FAILED') this.state = 'STOPPED';
  }
}

/**
 * Application composition boundary: AWS is registered once and only its service
 * facades are passed into EventAudit. EventAudit does not depend on this module.
 */
@Global()
@Module({})
export class SharedAuditAwsCompositionModule {
  static register(options: SharedAuditAwsCompositionOptions): DynamicModule {
    const awsModule = AwsModule.register(options.aws);
    const auditModule = SharedAuditModule.registerAsync({
      imports: [awsModule],
      inject: [AwsKmsService, AwsS3Service],
      useFactory: async (kms: AwsKmsService, s3: AwsS3Service) => {
        const crypto = await createAwsKmsAuditCryptoProvider(kms, {
          activeKeyArn: options.audit.activeKeyArn,
          verificationKeyArns: options.audit.verificationKeyArns,
        });
        const adapters = createAwsS3AuditCheckpointAdapters(s3, crypto, {
          bucket: options.audit.bucket,
          retentionDays: options.audit.retentionDays,
          ...(options.audit.prefix ? { prefix: options.audit.prefix } : {}),
        });
        return {
          keyProvider: crypto,
          options: {
            checkpointPublisher: adapters.store,
            checkpointVerifier: adapters.verifier,
            checkpointWorkerOptions: {
              workerId: options.audit.workerId,
              onFailure: failure => {
                const event = {
                  event: 'shared_audit_checkpoint_delivery_failure',
                  checkpointId: failure.checkpointId,
                  errorCode: failure.errorCode,
                  attempt: failure.attempt,
                  disposition: failure.disposition,
                };
                new Logger('SharedAuditCheckpointDelivery').warn(JSON.stringify(event));
              },
            },
          },
        };
      },
    });
    return {
      module: SharedAuditAwsCompositionModule,
      imports: [auditModule],
      providers: [
        AuditCheckpointWorkerLifecycle,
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
      ],
      exports: [
        AuditCheckpointWorkerLifecycle,
        DomainEventSchemaRegistry,
        MongoDomainEventOutboxStore,
        TransactionalEventAuditAppender,
        auditModule,
      ],
    };
  }

  static registerFromEnvironment(): DynamicModule {
    const options = parseSharedAuditAwsEnvironment();
    if (!options) throw new TypeError('AUDIT_AWS_INTEGRATION_DISABLED');
    return SharedAuditAwsCompositionModule.register(options);
  }
}
