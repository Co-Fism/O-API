import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';
import { SellerApplicationStatus } from '../../Domain/Enums/SellerApplicationStatus.enum.js';
import { SellerApplicationActorType } from '../../Domain/Enums/SellerApplicationActorType.enum.js';
import { SellerBusinessType, SellerDocumentKind, SellerDocumentReviewStatus } from '../../PCCSellerApplication/Domain/Policies/SellerApplicationVerification.policy.js';
import type { SellerApplicationProfile } from '../../PCCSellerApplication/Domain/Policies/SellerApplicationVerification.policy.js';

@Schema({ _id: false })
export class SellerApplicationDocumentRef {
  @Prop({ type: String, required: true }) id!: string;
  @Prop({ type: String, default: null }) storageKey?: string | null;
  @Prop({ type: String, required: true }) originalName!: string;
  @Prop({ type: String, required: true }) mimeType!: string;
  @Prop({ type: Number, required: true }) size!: number;
  @Prop({ type: String, default: null }) contentHash?: string | null;
  @Prop({ type: String, enum: SellerDocumentKind, default: null }) documentKind?: SellerDocumentKind | null;
  @Prop({ type: String, default: null, maxlength: 120 }) documentTitle?: string | null;
  @Prop({ type: String, enum: SellerDocumentKind, default: null }) mappedDocumentKind?: SellerDocumentKind | null;
  @Prop({ type: String, required: true, enum: Object.values(SellerDocumentReviewStatus), default: SellerDocumentReviewStatus.PENDING_SCAN }) reviewStatus!: SellerDocumentReviewStatus;
  @Prop({ type: String, default: null }) scanEngine?: string | null;
  @Prop({ type: Date, default: null }) scannedAt?: Date | null;
  @Prop({ type: String, default: null }) reviewReason?: string | null;
  @Prop({ type: String, default: null }) reviewedBy?: string | null;
  @Prop({ type: Date, default: null }) reviewedAt?: Date | null;
  @Prop({ type: Date, required: true, default: Date.now }) uploadedAt!: Date;
}

export interface SellerApplicationNotificationOutboxItem {
  eventId: string;
  type: 'APPROVED' | 'REJECTED' | 'REAPPLY_ALLOWED' | 'EXPIRED';
  messageReason?: string;
  status: 'PENDING' | 'PROCESSING' | 'DELIVERED' | 'FAILED' | 'CANCELLED';
  attempts: number;
  nextAttemptAt: Date;
  lockedAt?: Date | null;
  deliveredAt?: Date | null;
  deliveredChannel?: 'EMAIL' | 'SMS' | null;
  lastError?: string | null;
  createdAt: Date;
}

export interface SellerApplicationDomainEventAttempt {
  attempt: number;
  kind: 'AUTOMATIC' | 'MANUAL_REPLAY';
  actorId?: string | null;
  outcome: 'PUBLISHED' | 'FAILED';
  errorCode?: string | null;
  at: Date;
}

@Schema({ _id: false, versionKey: false })
export class SellerApplicationDomainEventAttemptSchema {
  @Prop({ type: Number, required: true }) attempt!: number;
  @Prop({ type: String, enum: ['AUTOMATIC', 'MANUAL_REPLAY'], required: true }) kind!: 'AUTOMATIC' | 'MANUAL_REPLAY';
  @Prop({ type: String, default: null }) actorId?: string | null;
  @Prop({ type: String, enum: ['PUBLISHED', 'FAILED'], required: true }) outcome!: 'PUBLISHED' | 'FAILED';
  @Prop({ type: String, default: null }) errorCode?: string | null;
  @Prop({ type: Date, required: true }) at!: Date;
}

const SellerApplicationDomainEventAttemptSchemaFactory = SchemaFactory.createForClass(SellerApplicationDomainEventAttemptSchema);

@Schema({ _id: false, versionKey: false })
export class SellerApplicationDomainEventOutboxSchema {
  @Prop({ type: String, required: true }) eventId!: string;
  @Prop({ type: String, required: true }) eventName!: string;
  @Prop({ type: Number, required: false }) schemaVersion?: number;
  @Prop({ type: String, default: null }) correlationId?: string | null;
  @Prop({ type: MongooseSchema.Types.Mixed, required: true }) payload!: Record<string, unknown>;
  @Prop({ type: String, enum: ['PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED'], required: true }) status!: 'PENDING' | 'PROCESSING' | 'PUBLISHED' | 'FAILED';
  @Prop({ type: Number, default: 0 }) attempts!: number;
  @Prop({ type: Date, required: true }) nextAttemptAt!: Date;
  @Prop({ type: Date, default: null }) lockedAt?: Date | null;
  @Prop({ type: String, default: null }) lockToken?: string | null;
  @Prop({ type: String, enum: ['AUTOMATIC', 'MANUAL_REPLAY', null], default: null }) claimKind?: 'AUTOMATIC' | 'MANUAL_REPLAY' | null;
  @Prop({ type: Date, default: null }) publishedAt?: Date | null;
  @Prop({ type: String, default: null }) lastError?: string | null;
  @Prop({ type: Number, default: 0 }) replayCount?: number;
  @Prop({ type: Date, default: null }) lastReplayAt?: Date | null;
  @Prop({ type: String, default: null }) lastReplayBy?: string | null;
  @Prop({ type: [SellerApplicationDomainEventAttemptSchemaFactory], default: [] }) attemptHistory!: SellerApplicationDomainEventAttemptSchema[];
  @Prop({ type: Date, required: true }) createdAt!: Date;
}

const SellerApplicationDomainEventOutboxSchemaFactory = SchemaFactory.createForClass(SellerApplicationDomainEventOutboxSchema);

export interface SellerApplicationDomainEventOutboxItem {
  eventId: string;
  eventName: string;
  /** Optional only for legacy records created before the v1 contract. */
  schemaVersion?: number;
  correlationId?: string | null;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'PROCESSING' | 'PUBLISHED' | 'FAILED';
  attempts: number;
  nextAttemptAt: Date;
  lockedAt?: Date | null;
  /** Fences stale workers: only the current lease owner may acknowledge or retry. */
  lockToken?: string | null;
  claimKind?: 'AUTOMATIC' | 'MANUAL_REPLAY' | null;
  publishedAt?: Date | null;
  lastError?: string | null;
  replayCount?: number;
  lastReplayAt?: Date | null;
  lastReplayBy?: string | null;
  attemptHistory?: SellerApplicationDomainEventAttempt[];
  createdAt: Date;
}

export interface SellerApplicationDocumentCleanupItem {
  cleanupId: string;
  storageKey: string;
  status: 'PENDING' | 'PROCESSING' | 'DELIVERED' | 'FAILED';
  attempts: number;
  nextAttemptAt: Date;
  lockedAt?: Date | null;
  deliveredAt?: Date | null;
  lastError?: string | null;
  createdAt: Date;
}

@Schema({ timestamps: true, collection: 'seller_applications', optimisticConcurrency: true })
export class SellerApplicationSchema {
  @Prop({ type: String, required: true }) applicantUserId!: string;
  @Prop({ type: Boolean, default: true, index: true }) isCurrent!: boolean;
  @Prop({ type: Date, default: Date.now, index: true }) lastActivityAt!: Date;
  @Prop({ type: Date, default: Date.now, index: true }) statusChangedAt!: Date;
  @Prop({ type: Date, default: null, index: true }) reviewAssignedAt?: Date | null;
  @Prop({ type: Date, default: null }) reviewStartedAt?: Date | null;
  @Prop({ type: Date, default: null }) reviewCompletedAt?: Date | null;
  @Prop({ type: Boolean, default: false, index: true }) retentionCleanupQueued!: boolean;
  @Prop({ type: String, required: true, enum: Object.values(SellerApplicationStatus), default: SellerApplicationStatus.DRAFT, index: true }) status!: SellerApplicationStatus;
  @Prop({ type: Object, default: {} }) profile!: Partial<SellerApplicationProfile>;
  @Prop({ type: String, enum: SellerBusinessType, default: null, index: true }) businessType?: SellerBusinessType | null;
  @Prop({ type: [SchemaFactory.createForClass(SellerApplicationDocumentRef)], default: [] }) documentRefs!: SellerApplicationDocumentRef[];
  @Prop({ type: String, enum: ['EMAIL', 'SMS'], default: null }) verifiedChannel?: string | null;
  @Prop({ type: String, default: null }) verifiedContact?: string | null;
  @Prop({ type: String, default: null }) reviewOwnerId?: string | null;
  @Prop({ type: String, default: null }) decisionActorId?: string | null;
  @Prop({ type: String, enum: SellerApplicationActorType, default: null }) decisionActorType?: SellerApplicationActorType | null;
  @Prop({ type: String, default: null }) decisionReason?: string | null;
  @Prop({ type: Date, default: null }) decidedAt?: Date | null;
  @Prop({ type: Date, default: null, index: true }) activationExpiresAt?: Date | null;
  @Prop({ type: String, default: null }) activationApprovedBy?: string | null;
  @Prop({ type: Date, default: null }) activatedAt?: Date | null;
  @Prop({ type: Date, default: null }) submittedAt?: Date | null;
  @Prop({ type: Date, default: null, index: true }) cancelledAt?: Date | null;
  @Prop({ type: Number, default: 1 }) revision!: number;
  @Prop({ type: [Object], default: [] }) audit!: Array<Record<string, unknown>>;
  @Prop({ type: [Object], default: [] }) sensitiveAccessAudit!: Array<Record<string, unknown>>;
  @Prop({ type: [Object], default: [] }) notificationOutbox!: SellerApplicationNotificationOutboxItem[];
  @Prop({ type: [SellerApplicationDomainEventOutboxSchemaFactory], default: [] }) domainEventOutbox!: SellerApplicationDomainEventOutboxItem[];
  @Prop({ type: [Object], default: [] }) documentCleanupOutbox!: SellerApplicationDocumentCleanupItem[];
  createdAt!: Date;
  updatedAt!: Date;
}
export type SellerApplicationDocument = HydratedDocument<SellerApplicationSchema>;
export const SellerApplicationSchemaFactory = SchemaFactory.createForClass(SellerApplicationSchema);
// A user may have one current application plus any number of retained historical cancellations.
// The partial unique index below enforces one current record per applicant.
SellerApplicationSchemaFactory.index(
  { applicantUserId: 1 },
  {
    unique: true,
    name: 'uniq_seller_application_per_applicant',
    partialFilterExpression: { isCurrent: true },
  },
);
SellerApplicationSchemaFactory.index({ applicantUserId: 1, createdAt: -1 });
SellerApplicationSchemaFactory.index(
  { status: 1, statusChangedAt: 1, reviewOwnerId: 1 },
  { name: 'seller_application_review_queue_idx' },
);
SellerApplicationSchemaFactory.index(
  { reviewOwnerId: 1, reviewAssignedAt: -1 },
  { name: 'seller_application_reviewer_assignment_idx' },
);
SellerApplicationSchemaFactory.index(
  { 'audit.at': 1, 'audit.actorId': 1 },
  { name: 'seller_application_audit_actor_time_idx' },
);
SellerApplicationSchemaFactory.index(
  { status: 1, lastActivityAt: 1 },
  { name: 'seller_application_retention_sla_idx' },
);
SellerApplicationSchemaFactory.index({ status: 1, submittedAt: -1 });
SellerApplicationSchemaFactory.index({ 'profile.nationalId': 1 });
SellerApplicationSchemaFactory.index({ 'notificationOutbox.status': 1, 'notificationOutbox.nextAttemptAt': 1 });
SellerApplicationSchemaFactory.index({ 'documentCleanupOutbox.status': 1, 'documentCleanupOutbox.nextAttemptAt': 1 });
SellerApplicationSchemaFactory.index({ 'domainEventOutbox.status': 1, 'domainEventOutbox.nextAttemptAt': 1 });
SellerApplicationSchemaFactory.index(
  { 'notificationOutbox.status': 1, 'notificationOutbox.lockedAt': 1 },
  { name: 'seller_application_notification_lock_idx' },
);
SellerApplicationSchemaFactory.index(
  { 'documentCleanupOutbox.status': 1, 'documentCleanupOutbox.lockedAt': 1 },
  { name: 'seller_application_cleanup_lock_idx' },
);
SellerApplicationSchemaFactory.index(
  { 'domainEventOutbox.status': 1, 'domainEventOutbox.lockedAt': 1 },
  { name: 'seller_application_domain_event_lock_idx' },
);
