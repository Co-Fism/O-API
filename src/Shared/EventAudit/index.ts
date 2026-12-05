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

export { createAuditStreamId } from './Contracts/AuditStreamIdentity.js';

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

export {
  MongoDomainEventDispatcher,
  type DispatcherOptions,
  type DispatchOutcome,
} from './Dispatcher/MongoDomainEventDispatcher.js';

export {
  calculateRetryDelayMs,
  DEFAULT_OUTBOX_RETRY_POLICY,
  type RetryPolicyOptions,
} from './Dispatcher/RetryPolicy.js';

export {
  NonRetryablePublishError,
  RetryablePublishError,
  type DomainEventPublisher,
  type EventPublishContext,
} from './Dispatcher/DomainEventPublisher.js';

export {
  RedisStreamDomainEventPublisher,
} from './Dispatcher/RedisStreamDomainEventPublisher.js';

export {
  InboxConsumerPolicySchema,
  LEGACY_PERMANENT_INBOX_POLICY,
  type InboxConsumerPolicy,
} from './Contracts/InboxConsumerPolicy.js';

export {
  InboxConsumerPolicyRegistry,
} from './Registry/InboxConsumerPolicyRegistry.js';

export {
  MongoDomainEventInboxStore,
  InboxAdmissionLimitError,
  InboxStorageCapacityError,
} from './Persistence/MongoDomainEventInboxStore.js';

export type {
  InboxPersistencePort,
  InboxEventEnvelope,
  InboxConsumeResult,
} from './Persistence/InboxPersistencePort.js';

export {
  AUDIT_KEY_PROVIDER,
  HmacSha256AuditSigner,
  CompositeAuditCryptoProvider,
  StaticAuditKeyring,
  type AuditKeyProvider,
  type AuditCryptoProvider,
  type AuditSignature,
  type AuditSignatureAlgorithm,
} from './Persistence/AuditKeyProvider.js';

export {
  MongoAppendOnlyAuditStore,
} from './Persistence/MongoAppendOnlyAuditStore.js';

export type {
  AuditPersistencePort,
  StoredAuditRecord,
  AuditStreamVerification,
} from './Persistence/AuditPersistencePort.js';

export { SharedAuditModule } from './SharedAudit.module.js';

export {
  RedisStreamDomainEventConsumer,
  NonRetryableDomainEventConsumerError,
  type RedisStreamDomainEventConsumerOptions,
  type RedisStreamDomainEventHandler,
  type RedisStreamDomainEventPollResult,
} from './Inbox/RedisStreamDomainEventConsumer.js';

export {
  SharedMongoDomainEventInboxService,
} from './Inbox/SharedMongoDomainEventInbox.service.js';

export {
  RedisStreamDomainEventConsumerWorker,
  type RedisStreamDomainEventPoller,
  type RedisStreamDomainEventConsumerWorkerFailure,
  type RedisStreamDomainEventConsumerWorkerOptions,
} from './Inbox/RedisStreamDomainEventConsumerWorker.js';

export {
  createReliabilitySignal,
  ReliabilitySignalSchema,
  reliabilitySeverityRank,
  type CreateReliabilitySignalInput,
  type ReliabilitySignal,
} from './Contracts/ReliabilitySignal.js';

export {
  MongoReliabilitySignalStore,
} from './Persistence/MongoReliabilitySignalStore.js';

export {
  MongoReliabilitySignalRecorder,
} from './Persistence/MongoReliabilitySignalRecorder.js';

export type {
  ReliabilityIncident,
  ReliabilityIncidentStatus,
  ReliabilityIncidentQuery,
  ReliabilitySignalQuery,
  ReliabilitySignalAppendResult,
  ReliabilitySignalPersistencePort,
  ReliabilityReadScope,
  ReliabilityIncidentActionType,
  ReliabilityIncidentAction,
  ReliabilityIncidentTransitionInput,
  ReliabilityIncidentTransitionResult,
} from './Persistence/ReliabilitySignalPersistencePort.js';

export {
  ReliabilityIncidentControlService,
  type ReliabilityIncidentCommand,
  type ReliabilityIncidentCommandAuthorizer,
} from './Operations/ReliabilityIncidentControlService.js';

export {
  MongoReliabilityAlertOutbox,
  type ReliabilityAlertMessage,
  type ReliabilityAlertClaim,
  type ReliabilityAlertOutboxOptions,
} from './Persistence/MongoReliabilityAlertOutbox.js';

export {
  ReliabilityAlertDeliveryWorker,
  type ReliabilityAlertSender,
  type ReliabilityAlertDeliveryWorkerOptions,
} from './Operations/ReliabilityAlertDeliveryWorker.js';

export {
  MongoReliabilityReadAuditStore,
  type ReliabilityReadAuditInput,
  type ReliabilityReadAuditRecord,
  type ReliabilityReadResource,
} from './Persistence/MongoReliabilityReadAuditStore.js';

export {
  ReliabilityIncidentReadService,
  type ReliabilityIncidentReadAuthorizer,
} from './Operations/ReliabilityIncidentReadService.js';

export { AwsKmsAuditCryptoProvider, type AwsKmsSignInput, type AwsKmsSignOutput, type AwsKmsSignOperation, type AwsKmsPublicKey } from './Persistence/AwsKmsAuditCryptoProvider.js';

export { createAuditSignatureBytes, type AuditSignaturePayload } from './Persistence/AuditSignatureBytes.js';

export { AwsS3ImmutableAuditCheckpointStore, type AuditCheckpointInput, type AuditCheckpointPublishResult, type AwsS3PutCheckpointInput, type AwsS3PutCheckpointOutput, type AwsS3ExistingCheckpoint, type AwsS3BucketReadiness, type AwsS3PutCheckpointOperation, type AwsS3GetCheckpointOperation, type AwsS3AssertBucketReady } from './Persistence/AwsS3ImmutableAuditCheckpointStore.js';

export {
  MongoAuditCheckpointOutbox,
  type MongoAuditCheckpointOutboxOptions,
  type AuditCheckpointClaim,
} from './Persistence/MongoAuditCheckpointOutbox.js';
export {
  AuditCheckpointDeliveryWorker,
  type AuditCheckpointDeliveryWorkerOptions,
  type AuditCheckpointPublisher,
} from './Operations/AuditCheckpointDeliveryWorker.js';

export type { SharedAuditModuleOptions } from './SharedAudit.module.js';

export {
  AwsS3AuditCheckpointVerifier,
  type AwsS3AuditCheckpointVerification,
  type AwsS3ExpectedAuditHead,
  type AwsS3ListCheckpointVersionsInput,
  type AwsS3ListCheckpointVersionsOutput,
  type AwsS3ReadCheckpointVersionInput,
  type AwsS3ReadCheckpointVersionOutput,
  type AwsS3ListCheckpointVersionsOperation,
  type AwsS3ReadCheckpointVersionOperation,
} from './Persistence/AwsS3AuditCheckpointVerifier.js';

export { TransactionalEventAuditAppender, type TransactionalEventAuditAppendResult } from './Operations/TransactionalEventAuditAppender.js';

export {
  createAwsKmsAuditCryptoProvider,
  createAwsS3AuditCheckpointAdapters,
  type AwsKmsAuditProviderOptions,
  type AwsS3AuditCheckpointOptions,
} from './Persistence/AwsSharedFacadeAdapters.js';

export { SharedEventInboxModule } from './SharedEventInbox.module.js';

export { SharedEventInboxWorkerRuntime, type SharedEventInboxWorker } from './Inbox/SharedEventInboxWorkerRuntime.js';

export { AuditCheckpointRecoveryService, type AuditCheckpointRecoveryAuthorizer, type AuditCheckpointReplayCommand } from './Operations/AuditCheckpointRecoveryService.js';
