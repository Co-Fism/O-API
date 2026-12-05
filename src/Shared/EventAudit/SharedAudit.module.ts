import { DynamicModule, Module } from '@nestjs/common';
import type { Provider } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { AuditCryptoProvider, AuditKeyProvider } from './Persistence/AuditKeyProvider.js';
import { AUDIT_KEY_PROVIDER } from './Persistence/AuditKeyProvider.js';
import { MongoAppendOnlyAuditStore } from './Persistence/MongoAppendOnlyAuditStore.js';
import { MongoAuditCheckpointOutbox, type MongoAuditCheckpointOutboxOptions } from './Persistence/MongoAuditCheckpointOutbox.js';
import { AuditCheckpointDeliveryWorker, type AuditCheckpointDeliveryWorkerOptions, type AuditCheckpointPublisher } from './Operations/AuditCheckpointDeliveryWorker.js';
import { AwsS3AuditCheckpointVerifier } from './Persistence/AwsS3AuditCheckpointVerifier.js';
import { MongoReliabilitySignalStore } from './Persistence/MongoReliabilitySignalStore.js';
import { MongoReliabilitySignalRecorder } from './Persistence/MongoReliabilitySignalRecorder.js';
import { MongoReliabilityAlertOutbox } from './Persistence/MongoReliabilityAlertOutbox.js';
import { MongoReliabilityReadAuditStore } from './Persistence/MongoReliabilityReadAuditStore.js';
import { SharedEventAuditOperationsService } from './Operations/SharedEventAuditOperationsService.js';

export interface SharedAuditModuleOptions {
  /** Supplying a publisher enables transactional checkpoint enqueue and exposes the delivery worker. */
  checkpointPublisher?: AuditCheckpointPublisher;
  /** Independent read/verification path for immutable external checkpoints. */
  checkpointVerifier?: AwsS3AuditCheckpointVerifier;
  checkpointWorkerOptions?: AuditCheckpointDeliveryWorkerOptions;
  checkpointOutboxOptions?: MongoAuditCheckpointOutboxOptions;
}

export interface SharedAuditModuleRegistration {
  keyProvider: AuditKeyProvider | AuditCryptoProvider;
  options?: SharedAuditModuleOptions;
}

export interface SharedAuditModuleAsyncOptions {
  imports?: DynamicModule['imports'];
  inject?: (string | symbol | Function)[];
  useFactory: (...dependencies: any[]) => Promise<SharedAuditModuleRegistration> | SharedAuditModuleRegistration;
}

const SHARED_AUDIT_REGISTRATION = Symbol.for('O_API_SHARED_AUDIT_REGISTRATION');

/**
 * EventAudit owns audit semantics and persistence. Infrastructure providers are
 * supplied by the application composition root; this module never imports AWS SDK clients.
 */
@Module({})
export class SharedAuditModule {
  static register(keyProvider: AuditKeyProvider | AuditCryptoProvider, options: SharedAuditModuleOptions = {}): DynamicModule {
    if (options.checkpointPublisher && (!options.checkpointWorkerOptions || !options.checkpointVerifier)) {
      throw new TypeError('AUDIT_CHECKPOINT_WORKER_AND_VERIFIER_OPTIONS_REQUIRED');
    }
    return this.create({
      provide: SHARED_AUDIT_REGISTRATION,
      useValue: { keyProvider, options } satisfies SharedAuditModuleRegistration,
    }, [], Boolean(options.checkpointPublisher));
  }

  static registerAsync(options: SharedAuditModuleAsyncOptions): DynamicModule {
    if (typeof options?.useFactory !== 'function') throw new TypeError('SHARED_AUDIT_ASYNC_FACTORY_REQUIRED');
    return this.create({
      provide: SHARED_AUDIT_REGISTRATION,
      useFactory: options.useFactory,
      inject: options.inject ?? [],
    }, options.imports ?? [], true);
  }

  private static create(registrationProvider: Provider, imports: DynamicModule['imports'] = [], includeCheckpointWorker = false): DynamicModule {
    const providers: Provider[] = [
      registrationProvider,
      {
        provide: AUDIT_KEY_PROVIDER,
        useFactory: (registration: SharedAuditModuleRegistration) => registration.keyProvider,
        inject: [SHARED_AUDIT_REGISTRATION],
      },
      MongoReliabilitySignalStore,
      MongoReliabilitySignalRecorder,
      {
        provide: MongoReliabilityReadAuditStore,
        useFactory: (connection: import('mongoose').Connection) => new MongoReliabilityReadAuditStore(connection),
        inject: [getConnectionToken()],
      },
      {
        provide: MongoReliabilityAlertOutbox,
        useFactory: (connection: import('mongoose').Connection) => new MongoReliabilityAlertOutbox(connection),
        inject: [getConnectionToken()],
      },
      MongoAppendOnlyAuditStore,
      SharedEventAuditOperationsService,
    ];
    const exports: DynamicModule['exports'] = [
      MongoAppendOnlyAuditStore, MongoReliabilitySignalStore, MongoReliabilitySignalRecorder,
      MongoReliabilityAlertOutbox, MongoReliabilityReadAuditStore, SharedEventAuditOperationsService,
    ];

    if (includeCheckpointWorker) {
      providers.push({
        provide: MongoAuditCheckpointOutbox,
        useFactory: (connection: import('mongoose').Connection, registration: SharedAuditModuleRegistration) => {
          if (!registration.options?.checkpointPublisher) throw new Error('AUDIT_CHECKPOINT_PUBLISHER_REQUIRED');
          return new MongoAuditCheckpointOutbox(connection, registration.options.checkpointOutboxOptions);
        },
        inject: [getConnectionToken(), SHARED_AUDIT_REGISTRATION],
      });
      providers.push({
        provide: AuditCheckpointDeliveryWorker,
        useFactory: (outbox: MongoAuditCheckpointOutbox, registration: SharedAuditModuleRegistration) => {
          const registrationOptions = registration.options;
          if (!registrationOptions?.checkpointPublisher || !registrationOptions.checkpointWorkerOptions) {
            throw new TypeError('AUDIT_CHECKPOINT_WORKER_CONFIGURATION_REQUIRED');
          }
          return new AuditCheckpointDeliveryWorker(outbox, registrationOptions.checkpointPublisher, registrationOptions.checkpointWorkerOptions);
        },
        inject: [MongoAuditCheckpointOutbox, SHARED_AUDIT_REGISTRATION],
      });
      providers.push({
        provide: AwsS3AuditCheckpointVerifier,
        useFactory: (registration: SharedAuditModuleRegistration) => {
          const verifier = registration.options?.checkpointVerifier;
          if (!verifier) throw new TypeError('AUDIT_CHECKPOINT_VERIFIER_REQUIRED');
          return verifier;
        },
        inject: [SHARED_AUDIT_REGISTRATION],
      });
      exports.push(MongoAuditCheckpointOutbox, AuditCheckpointDeliveryWorker, AwsS3AuditCheckpointVerifier);
    }

    return { module: SharedAuditModule, imports, providers, exports };
  }
}
