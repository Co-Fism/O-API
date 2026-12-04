import { DynamicModule, Module } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { AuditKeyProvider } from './Persistence/AuditKeyProvider.js';
import { AUDIT_KEY_PROVIDER } from './Persistence/AuditKeyProvider.js';
import { MongoAppendOnlyAuditStore } from './Persistence/MongoAppendOnlyAuditStore.js';
import { MongoReliabilitySignalStore } from './Persistence/MongoReliabilitySignalStore.js';
import { MongoReliabilitySignalRecorder } from './Persistence/MongoReliabilitySignalRecorder.js';
import { MongoReliabilityAlertOutbox } from './Persistence/MongoReliabilityAlertOutbox.js';

/**
 * Register only with a secret-manager/KMS-backed key provider in production.
 * The module deliberately does not read environment variables or reuse JWT keys.
 */
@Module({})
export class SharedAuditModule {
  static register(keyProvider: AuditKeyProvider): DynamicModule {
    return {
      module: SharedAuditModule,
      providers: [
        { provide: AUDIT_KEY_PROVIDER, useValue: keyProvider },
        MongoReliabilitySignalStore,
        MongoReliabilitySignalRecorder,
        {
          provide: MongoReliabilityAlertOutbox,
          useFactory: (connection: import('mongoose').Connection) => new MongoReliabilityAlertOutbox(connection),
          inject: [getConnectionToken()],
        },
        MongoAppendOnlyAuditStore,
      ],
      exports: [MongoAppendOnlyAuditStore, MongoReliabilitySignalStore, MongoReliabilitySignalRecorder, MongoReliabilityAlertOutbox],
    };
  }
}
