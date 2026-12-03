export {
  createDomainEventEnvelope,
  parseDomainEventEnvelope,
  DomainEventEnvelopeSchema,
  type CreateDomainEventEnvelopeInput,
  type DomainEventEnvelope,
} from './Contracts/DomainEventEnvelope.js';

export {
  createOperationAttempt,
  finishOperationAttempt,
  OperationAttemptSchema,
  type CreateOperationAttemptInput,
  type OperationAttempt,
} from './Contracts/OperationAttempt.js';

export {
  createAuditRecord,
  AuditRecordSchema,
  type CreateAuditRecordInput,
  type AuditRecord,
} from './Contracts/AuditRecord.js';

export {
  JsonValueSchema,
  deepFreezeJson,
  type JsonValue,
} from './Contracts/JsonValue.js';

export {
  DomainEventSchemaRegistry,
  UnsupportedDomainEventVersionError,
} from './Registry/DomainEventSchemaRegistry.js';

export {
  EventRetentionPolicySchema,
  snapshotEventRetentionPolicy,
  type EventRetentionPolicy,
  type EventRetentionSnapshot,
} from './Contracts/EventRetentionPolicy.js';

export {
  MongoDomainEventOutboxStore,
} from './Persistence/MongoDomainEventOutboxStore.js';

export type {
  OutboxPersistencePort,
  OutboxClaim,
  OutboxEventStatus,
  StoredOutboxEvent,
} from './Persistence/OutboxPersistencePort.js';
