import { DynamicModule, Module } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { AuditCryptoProvider, AuditKeyProvider } from './Persistence/AuditKeyProvider.js';
import { AUDIT_KEY_PROVIDER } from './Persistence/AuditKeyProvider.js';
import { MongoAppendOnlyAuditStore } from './Persistence/MongoAppendOnlyAuditStore.js';
import { MongoReliabilitySignalStore } from './Persistence/MongoReliabilitySignalStore.js';
import { MongoReliabilitySignalRecorder } from './Persistence/MongoReliabilitySignalRecorder.js';
import { MongoReliabilityAlertOutbox } from './Persistence/MongoReliabilityAlertOutbox.js';
import { MongoReliabilityReadAuditStore } from './Persistence/MongoReliabilityReadAuditStore.js';

/**
 * Register only with a secret-manager/KMS-backed key provider in production.
 * The module deliberately does not read environment variables or reuse JWT keys.
 */
@Module({})
export class SharedAuditModule {
  static register(keyProvider: AuditKeyProvider | AuditCryptoProvider): DynamicModule {
    return {
      module: SharedAuditModule,
      providers: [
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
      ],
      exports: [MongoAppendOnlyAuditStore, MongoReliabilitySignalStore, MongoReliabilitySignalRecorder, MongoReliabilityAlertOutbox, MongoReliabilityReadAuditStore],
    };
  }
}
