import { DynamicModule, Module } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { AuditCryptoProvider, AuditKeyProvider } from './Persistence/AuditKeyProvider.js';
import { AUDIT_KEY_PROVIDER } from './Persistence/AuditKeyProvider.js';
import { MongoAppendOnlyAuditStore } from './Persistence/MongoAppendOnlyAuditStore.js';
import { MongoAuditCheckpointOutbox, type MongoAuditCheckpointOutboxOptions } from './Persistence/MongoAuditCheckpointOutbox.js';
import { AuditCheckpointDeliveryWorker, type AuditCheckpointDeliveryWorkerOptions, type AuditCheckpointPublisher } from './Operations/AuditCheckpointDeliveryWorker.js';
import { MongoReliabilitySignalStore } from './Persistence/MongoReliabilitySignalStore.js';
import { MongoReliabilitySignalRecorder } from './Persistence/MongoReliabilitySignalRecorder.js';
import { MongoReliabilityAlertOutbox } from './Persistence/MongoReliabilityAlertOutbox.js';
import { MongoReliabilityReadAuditStore } from './Persistence/MongoReliabilityReadAuditStore.js';

export interface SharedAuditModuleOptions {
  /** Supplying a publisher enables transactional checkpoint enqueue and exposes the delivery worker. */
  checkpointPublisher?: AuditCheckpointPublisher;
  checkpointWorkerOptions?: AuditCheckpointDeliveryWorkerOptions;
  checkpointOutboxOptions?: MongoAuditCheckpointOutboxOptions;
}

/**
 * Register with an asynchronous crypto provider. Production should use AWS KMS
 * and supply a real immutable checkpoint publisher; local HMAC keyrings are
 * intended only for tests and controlled development.
 */
@Module({})
export class SharedAuditModule {
  static register(keyProvider: AuditKeyProvider | AuditCryptoProvider, options: SharedAuditModuleOptions = {}): DynamicModule {
    const providers: DynamicModule['providers'] = [
      { provide: AUDIT_KEY_PROVIDER, useValue: keyProvider },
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
    ];
    const exports: DynamicModule['exports'] = [
      MongoAppendOnlyAuditStore, MongoReliabilitySignalStore, MongoReliabilitySignalRecorder,
      MongoReliabilityAlertOutbox, MongoReliabilityReadAuditStore,
    ];

    if (options.checkpointPublisher) {
      if (!options.checkpointWorkerOptions) {
        throw new TypeError('AUDIT_CHECKPOINT_WORKER_OPTIONS_REQUIRED');
      }
      providers.push({
        provide: MongoAuditCheckpointOutbox,
        useFactory: (connection: import('mongoose').Connection) =>
          new MongoAuditCheckpointOutbox(connection, options.checkpointOutboxOptions),
        inject: [getConnectionToken()],
      });
      providers.push({
        provide: AuditCheckpointDeliveryWorker,
        useFactory: (outbox: MongoAuditCheckpointOutbox) =>
          new AuditCheckpointDeliveryWorker(outbox, options.checkpointPublisher!, options.checkpointWorkerOptions!),
        inject: [MongoAuditCheckpointOutbox],
      });
      exports.push(MongoAuditCheckpointOutbox, AuditCheckpointDeliveryWorker);
    }

    return { module: SharedAuditModule, providers, exports };
  }
}
