import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { Redis } from 'ioredis';
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import { JwtService } from '@nestjs/jwt';
import { TokenRevocationService } from '../../../../../Shared/Security/TokenRevocation.service.js';
import { Cron } from '@nestjs/schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UserService } from '../../../Application/Services/User.service.js';
import { PCCUsersService } from '../../../../PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js';
import { AccountControlStatus } from '../../../../PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js';
import { IUserRepository } from '../../../Domain/Repositories/User.repository.interface.js';
import { UserId } from '../../../Domain/ValueObjects/UserId.vo.js';
import { UserRole } from '../../../Domain/Enums/Role.enum.js';
import { AdminLevel } from '../../../Domain/Enums/AdminLevel.enum.js';
import { NotificationService } from '../../../../Notification/Application/Services/Notification.service.js';
import { SellerApplicationSchema, SellerApplicationDocument, SellerApplicationNotificationOutboxItem, SellerApplicationDocumentCleanupItem, SellerApplicationDomainEventOutboxItem, SellerApplicationDomainEventAttempt } from '../../Infrastructure/Schemas/SellerApplication.schema.js';
import { SellerApplicationStatus } from '../../Domain/Enums/SellerApplicationStatus.enum.js';
import { SellerApplication, } from '../../Domain/Entities/SellerApplication.entity.js';
import { SellerApplicationActorType } from '../../Domain/Enums/SellerApplicationActorType.enum.js';
import {
  SaveSellerApplicationDto,
  SellerApplicationDecisionDto,
  CompleteSellerActivationDto,
} from '../Dtos/SellerApplication.dto.js';
import { PrivateSellerDocumentStorage } from '../../Infrastructure/Storage/PrivateSellerDocumentStorage.service.js';
import { UserSchema, UserDocument } from '../../../Infrastructure/Schemas/User.schema.js';
import { SellerBusinessType, SellerDocumentKind, SellerDocumentReviewStatus, requiredSellerDocuments, validateSellerApplicationProfile, validateSellerApplicationDraft, mergeSellerApplicationDraftProfile, documentKindsForBusinessType, requiredDocumentKindsForBusinessType, sellerDocumentTitle, type SellerApplicationProfile } from '../../Domain/Policies/SellerApplicationVerification.policy.js';
import { SELLER_DOCUMENT_MALWARE_SCANNER } from '../Ports/SellerDocumentMalwareScanner.port.js';
import type { SellerDocumentMalwareScannerPort } from '../Ports/SellerDocumentMalwareScanner.port.js';
import { SellerDocumentAccessAuditSchema, SellerDocumentAccessOperation, SellerDocumentAccessOutcome } from '../../Infrastructure/Schemas/SellerDocumentAccessAudit.schema.js';
import { RedisCapacityLimiter, type RedisCapacityLease } from '../../../../../Shared/Redis/RedisCapacityLimiter.service.js';
import type { SellerDocumentAccessAuditDocument } from '../../Infrastructure/Schemas/SellerDocumentAccessAudit.schema.js';
import { SellerApplicationLifecycleAuditService } from '../../Infrastructure/Audit/SellerApplicationLifecycleAudit.service.js';
import { currentSellerApplicationCorrelationId } from '../../Infrastructure/Audit/SellerApplicationLifecycleContext.js';

// Keep libvips from creating a large per-process worker pool under upload load.
sharp.concurrency(1);

const OTP_TTL = 300;

function isMongoConnectivityError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 3) return false;
  const candidate = error as { name?: unknown; cause?: unknown };
  const connectivityNames = new Set([
    'MongoServerSelectionError',
    'MongoNetworkError',
    'MongoNetworkTimeoutError',
    'MongoTopologyClosedError',
    'MongoNotConnectedError',
  ]);
  if (typeof candidate.name === 'string' && connectivityNames.has(candidate.name)) return true;
  return candidate.cause !== undefined && isMongoConnectivityError(candidate.cause, depth + 1);
}
function sanitizeDecisionReason(value: string): string {
  return value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/\b\d{10}\b/g, '[redacted-id]')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[redacted-number]')
    .slice(0, 1000);
}

const DOMAIN_EVENT_PAYLOAD_FIELDS: Record<string, readonly string[]> = {
  SellerApplicationCreatedEvent: ['applicationId', 'occurredAt'],
  SellerApplicationSubmittedEvent: ['applicationId', 'revision', 'occurredAt'],
  SellerApplicationDecisionRecordedEvent: ['applicationId', 'status', 'actorId', 'actorType', 'reason', 'occurredAt'],
  SellerApplicationActivationEvent: ['applicationId', 'action', 'occurredAt'],
  SellerApplicationLifecycleEvent: ['applicationId', 'action', 'actorId', 'previousStatus', 'status', 'occurredAt', 'documentId', 'decision', 'documentKind', 'mappedDocumentKind', 'previousReviewStatus', 'previousReviewerId', 'reviewerId'],
};
function allowlistedDomainEventPayload(eventName: string, source: Record<string, unknown>): Record<string, unknown> {
  const fields = DOMAIN_EVENT_PAYLOAD_FIELDS[eventName];
  if (!fields) throw new Error('UNSUPPORTED_DOMAIN_EVENT');
  const payload: Record<string, unknown> = {};
  for (const field of fields) {
    const value = source[field];
    if (value !== undefined) payload[field] = field === 'reason' && typeof value === 'string' ? sanitizeDecisionReason(value) : value;
  }
  return payload;
}
function otpHash(purpose: 'CONTACT_VERIFICATION' | 'SELLER_ACTIVATION', applicationId: string, userId: string, target: string, code: string): string {
  const secret = process.env.OTP_HASH_SECRET ?? process.env.JWT_SECRET;
  if (
    !secret
  ) {
    throw new Error('OTP_HASH_SECRET or JWT_SECRET must be configured.');
  }
  return createHmac('sha256', secret).update([purpose, applicationId, userId, target, code].join(':')).digest('hex');
}

@Injectable()
export class SellerApplicationService {
  private lastDomainEventMongoWarningAt = 0;

  constructor(
    @InjectModel(SellerApplicationSchema.name) private readonly model: Model<SellerApplicationDocument>,
    @InjectModel(UserSchema.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(SellerDocumentAccessAuditSchema.name) private readonly accessAuditModel: Model<SellerDocumentAccessAuditDocument>,
    @Inject('IUserRepository') private readonly users: IUserRepository,
    private readonly pccUsers: PCCUsersService,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    private readonly capacity: RedisCapacityLimiter,
    private readonly userService: UserService,
    private readonly jwt: JwtService,
    private readonly tokenRevocation: TokenRevocationService,
    private readonly notifications: NotificationService,
    private readonly documentStorage: PrivateSellerDocumentStorage,
    @Inject(SELLER_DOCUMENT_MALWARE_SCANNER) private readonly malwareScanner: SellerDocumentMalwareScannerPort,
    private readonly lifecycleAudit: SellerApplicationLifecycleAuditService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private async hasActivePccGovernance(userId: string): Promise<boolean> {
    const registry = await this.pccUsers.findByUserId(userId);
    const hasProfile = await this.pccUsers.hasAccessProfile(userId);
    const control = await this.pccUsers.getAccountControlProfile(userId);
    return Boolean(registry && hasProfile && control?.status === AccountControlStatus.ACTIVE);
  }

  private async isSellerRoleAuthoritative(userId: string, legacyRole: UserRole | undefined): Promise<boolean> {
    const mode = (process.env.PCC_AUTHORIZATION_MODE ?? 'SHADOW').trim().toUpperCase();
    if (mode !== 'SHADOW' && mode !== 'ENFORCE') {
      throw new ServiceUnavailableException('PCC authorization mode is invalid.');
    }
    if (mode === 'ENFORCE') {
      const access = await this.pccUsers.getEffectiveAccessProfile(userId);
      return Boolean(access?.roles.some(role => role.key === UserRole.SELLER));
    }
    return legacyRole === UserRole.SELLER;
  }

  private async getApplicant(userId: string) {
    const user = await this.users.findById(UserId.createFromPlain(userId));
    if (
      !user
    ) {
      throw new NotFoundException('User not found.');
    }
    if (
      ![UserRole.USER, UserRole.CUSTOMER].includes(user.getRole().getValue())
    ) {
      throw new ForbiddenException('Only USER or CUSTOMER accounts can apply for seller status.');
    }
    return user;
  }

  private async getOwned(applicationId: string, userId: string) {
    // Reject malformed identifiers before Mongoose casts them. Besides returning
    // a stable 404, this prevents attacker-controlled cast failures reaching logs.
    if (!isValidObjectId(applicationId)) {
      throw new NotFoundException('Seller application not found.');
    }
    const app = await this.model.findOne({ _id: applicationId, applicantUserId: userId });
    if (
      !app
    ) {
      throw new NotFoundException('Seller application not found.');
    }
    return app;
  }


  private toDomain(app: SellerApplicationDocument): SellerApplication {
    const decision = app.decisionActorId ? {
      actorId: app.decisionActorId,
      actorType: app.decisionActorType ?? SellerApplicationActorType.ADMIN,
      reason: app.decisionReason ?? null,
      decidedAt: app.decidedAt ?? new Date(),
    } : null;
    return SellerApplication.restore({
      id: app.id,
      applicantUserId: app.applicantUserId,
      status: app.status,
      profile: (app.profile ?? {}) as Record<string, unknown>,
      documentRefs: (app.documentRefs ?? []).filter(item => typeof item.storageKey === 'string' && item.storageKey.length > 0).map(item => ({
        id: item.id, storageKey: item.storageKey as string, originalName: item.originalName,
        mimeType: item.mimeType, size: item.size, uploadedAt: item.uploadedAt,
      })),
      verifiedChannel: app.verifiedChannel === 'EMAIL' || app.verifiedChannel === 'SMS' ? app.verifiedChannel : null,
      verifiedContact: app.verifiedContact ?? null,
      reviewOwnerId: app.reviewOwnerId ?? null,
      decision,
      activationExpiresAt: app.activationExpiresAt ?? null,
      activationApprovedBy: app.activationApprovedBy ?? null,
      activatedAt: app.activatedAt ?? null,
      submittedAt: app.submittedAt ?? null,
      revision: app.revision ?? 1,
      createdAt: app.createdAt ?? new Date(),
      updatedAt: app.updatedAt ?? new Date(),
    });
  }

  private sanitizeAuditDetails(value: unknown, fieldName?: string): unknown {
    if (value instanceof Date) return value;
    // Stable internal identifiers are metadata, not free-text and must remain correlatable.
    if (typeof value === 'string') {
      if (/^(applicationId|documentId|actorId|reviewerId|previousReviewerId|correlationId|causationId|operationId|attemptId|eventId|tenantId|jobId)$/i.test(fieldName ?? '')) return value;
      return sanitizeDecisionReason(value);
    }
    if (Array.isArray(value)) return value.map(item => this.sanitizeAuditDetails(item));
    if (!value || typeof value !== 'object') return value;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/password|secret|token|otp|storagekey|content.?hash|file.?name|original.?name|national.?id|phone|email/i.test(key)) continue;
      result[key] = this.sanitizeAuditDetails(entry, key);
    }
    return result;
  }

  private async audit(app: SellerApplicationDocument, action: string, actorId: string, details: Record<string, unknown> = {}): Promise<void> {
    const at = new Date();
    // This signed row is pre-commit intent, not proof of a committed mutation.
    // The embedded audit and outbox records are persisted with the state change.
    const correlationId = currentSellerApplicationCorrelationId() ?? randomUUID();
    const sanitizedDetails = this.sanitizeAuditDetails({ ...details, status: app.status }) as Record<string, unknown>;
    app.audit.push({ action, actorId, correlationId, evidenceType: 'COMMITTED_WITH_APPLICATION', details: sanitizedDetails, at });
    const documentId = typeof details.documentId === 'string' && /^[0-9a-f-]{36}$/i.test(details.documentId) ? details.documentId : null;
    await this.lifecycleAudit.record({
      operation: 'seller_application.lifecycle.' + action.toLowerCase().replace(/[^a-z0-9_.-]/g, '_'),
      applicationId: app.id, documentId, actorId, method: 'INTERNAL',
      route: 'lifecycle/' + action.toLowerCase(),
      evidenceType: 'PRE_COMMIT_INTENT', outcome: 'ATTEMPTED', statusCode: 102,
      durationMs: 0, correlationId,
    });

    // OTP dispatches, reads, failed proofs and background reconciliation are
    // deliberately excluded: they must not let an abandoned application live forever.
    const meaningfulActions = new Set([
      'DRAFT_CREATED', 'DRAFT_SAVED', 'DRAFT_UPDATED',
      'DOCUMENT_SCAN_FAILED', 'DOCUMENT_REPLACED', 'DOCUMENT_UPLOADED',
      'DOCUMENT_REVIEWED', 'DOCUMENT_REMOVED', 'APPLICANT_DOCUMENT_RETURNED_TO_PREVIEW', 'SUBMITTED',
      'REVIEW_ASSIGNED', 'REVIEW_REASSIGNED', 'CHANGES_REQUESTED',
      'APPROVED_ACTIVATION_PENDING', 'REJECTED', 'CANCELLED_BY_APPLICANT',
      'ACTIVATION_STARTED', 'ACTIVATION_COMPLETED', 'ACTIVATION_DECLINED',
    ]);
    if (actorId !== 'system' && meaningfulActions.has(action)) app.lastActivityAt = at;
  }

  private async withApplicationMutationLease<T>(applicationId: string, operation: (lease: RedisCapacityLease) => Promise<T>): Promise<T> {
    if (!isValidObjectId(applicationId)) throw new NotFoundException('Seller application not found.');
    const lease = await this.capacity.acquire('seller-application-mutation:' + applicationId, 1, 120_000);
    if (!lease) throw new ConflictException('Another application operation is in progress. Please retry shortly.');
    try {
      lease.assertActive();
      return await operation(lease);
    } finally {
      await lease.release();
    }
  }

  async saveDraft(userId: string, dto: SaveSellerApplicationDto) {
    await this.getApplicant(userId);
    await this.model.init();
    await this.model.collection.createIndex(
      { applicantUserId: 1 },
      { unique: true, name: 'uniq_seller_application_per_applicant', partialFilterExpression: { isCurrent: true } },
    );

    const existing = await this.model.findOne({ applicantUserId: userId, isCurrent: true }).sort({ createdAt: -1 });
    if (existing) {
      return this.withApplicationMutationLease(existing.id, async lease => {
        lease.assertActive();
        const latest = await this.model.findOne({ applicantUserId: userId, isCurrent: true }).sort({ createdAt: -1 });
        return this.persistDraft(userId, dto, latest ?? null, lease);
      });
    }
    return this.persistDraft(userId, dto, null);
  }

  private async persistDraft(
    userId: string,
    dto: SaveSellerApplicationDto,
    existing: SellerApplicationDocument | null,
    lease?: RedisCapacityLease,
  ) {
    let app = existing;
    if (app) {
      if (app.retentionCleanupQueued) throw new ConflictException('Application retention expiry is already in progress.');
      const editableStatuses = [SellerApplicationStatus.DRAFT, SellerApplicationStatus.CONTACT_VERIFICATION_PENDING, SellerApplicationStatus.CHANGES_REQUESTED];
      if (!editableStatuses.includes(app.status)) {
        throw new ConflictException('An application record already exists for this account and cannot be replaced.');
      }
    } else {
      app = new this.model({
        applicantUserId: userId,
        isCurrent: true,
        lastActivityAt: new Date(),
        status: SellerApplicationStatus.DRAFT,
        profile: {},
        documentRefs: [],
        audit: [],
      });
    }

    if (app.isNew) this.queueDomainEvents(app, SellerApplication.create(app.id, userId), userId);

    let businessTypeChange: { from: string; to: string } | undefined;
    if (dto.profile) {
      const incomingProfile = dto.profile as Record<string, unknown>;
      const previousType = app.profile?.businessType;
      const nextType = incomingProfile?.businessType;
      if (previousType && nextType && previousType !== nextType) {
        if (![SellerApplicationStatus.DRAFT, SellerApplicationStatus.CONTACT_VERIFICATION_PENDING].includes(app.status)) {
          throw new ConflictException('Business type can only be changed while the application is in preview.');
        }
        businessTypeChange = { from: String(previousType), to: String(nextType) };
      }
      const mergedProfile = this.validateDraftProfile(
        mergeSellerApplicationDraftProfile((app.profile ?? {}) as Record<string, unknown>, dto.profile),
      );
      const aggregate = this.toDomain(app);
      aggregate.replaceProfile(mergedProfile as Record<string, unknown>);
      app.profile = aggregate.getProfile() as Partial<SellerApplicationProfile>;
    }

    app.revision += 1;
    await this.audit(app, app.isNew ? 'DRAFT_CREATED' : 'DRAFT_SAVED', userId, {
      revision: app.revision,
      ...(businessTypeChange ? { businessTypeChange } : {}),
    });
    lease?.assertActive();
    try {
      await app.save();
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && Number((error as { code?: unknown }).code) === 11000) {
        throw new ConflictException('An application record already exists for this account.');
      }
      if (error instanceof Error && error.name === 'VersionError' && !app.isNew) {
        const latest = await this.model.findById(app._id);
        const editableStatuses = [SellerApplicationStatus.DRAFT, SellerApplicationStatus.CONTACT_VERIFICATION_PENDING, SellerApplicationStatus.CHANGES_REQUESTED];
        if (latest && !latest.retentionCleanupQueued && editableStatuses.includes(latest.status) &&
            isDeepStrictEqual(latest.toObject().profile ?? {}, app.toObject().profile ?? {})) {
          return this.publicView(latest);
        }
        throw new ConflictException('Application was updated by another request. Reload and retry.');
      }
      throw error;
    }
    return this.publicView(app);
  }

  private validateDraftProfile(profile: unknown): Partial<SellerApplicationProfile> {
    try {
      return validateSellerApplicationDraft(profile);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Invalid seller application profile.',
      );
    }
  }

  private createDomainEventOutboxItems(
    aggregate: SellerApplication,
    previousStatus?: SellerApplicationStatus,
    actorId = 'system',
  ): SellerApplicationDomainEventOutboxItem[] {
    const now = new Date();
    const correlationId = currentSellerApplicationCorrelationId() ?? randomUUID();
    const entries: SellerApplicationDomainEventOutboxItem[] = aggregate.getDomainEvents().map((event) => {
      const eventName = event.constructor.name;
      const payload = allowlistedDomainEventPayload(eventName, event as unknown as Record<string, unknown>);
      return { eventId: randomUUID(), eventName, schemaVersion: 1, correlationId, payload,
        status: 'PENDING' as const, attempts: 0, nextAttemptAt: now, lockedAt: null,
        publishedAt: null, lastError: null, createdAt: now };
    });

    // Semantic domain events describe the business operation; this companion
    // lifecycle event records the exact persisted state transition uniformly.
    // Keeping both avoids forcing consumers to infer previousStatus from
    // operation-specific event shapes.
    const nextStatus = aggregate.getStatus() as SellerApplicationStatus;
    if (previousStatus !== undefined && previousStatus !== nextStatus) {
      const actionByTarget: Partial<Record<SellerApplicationStatus, string>> = {
        [SellerApplicationStatus.PENDING_REVIEW]: 'SUBMITTED',
        [SellerApplicationStatus.CHANGES_REQUESTED]: 'CHANGES_REQUESTED',
        [SellerApplicationStatus.APPROVED_ACTIVATION_PENDING]:
          previousStatus === SellerApplicationStatus.ACTIVATION_IN_PROGRESS
            ? 'ACTIVATION_RECOVERABLE_RETRY'
            : 'APPROVED_ACTIVATION_PENDING',
        [SellerApplicationStatus.REJECTED]: 'REJECTED',
        [SellerApplicationStatus.ACTIVATION_IN_PROGRESS]: 'ACTIVATION_STARTED',
        [SellerApplicationStatus.COMPLETED]: 'ACTIVATION_COMPLETED',
        [SellerApplicationStatus.DECLINED]: 'ACTIVATION_DECLINED',
        [SellerApplicationStatus.EXPIRED]: 'ACTIVATION_EXPIRED',
      };
      const action = actionByTarget[nextStatus];
      if (!action) {
        throw new Error('UNMAPPED_SELLER_APPLICATION_STATUS_TRANSITION:' + previousStatus + '->' + nextStatus);
      }
      entries.push(this.createLifecycleDomainEventOutboxItem(
        aggregate.toPrimitives().id,
        action,
        actorId,
        previousStatus,
        nextStatus,
        now,
      ));
    }
    return entries;
  }

  private queueDomainEvents(app: SellerApplicationDocument, aggregate: SellerApplication, actorId = 'system'): void {
    const entries = this.createDomainEventOutboxItems(aggregate, app.status, actorId);
    if (entries.length) app.domainEventOutbox.push(...entries as any[]);
    aggregate.clearEvents();
  }

  /**
   * Lifecycle transitions persisted with a direct MongoDB CAS still enter the
   * durable outbox. Keep this payload small: never copy profile, document,
   * contact or storage data into integration events.
   */
  private createLifecycleDomainEventOutboxItem(
    applicationId: string,
    action: string,
    actorId: string,
    previousStatus: string,
    status: string,
    occurredAt = new Date(),
    details: Record<string, unknown> = {},
  ): SellerApplicationDomainEventOutboxItem {
    const safeDetails: Record<string, unknown> = {};
    for (const key of ['documentId', 'decision', 'documentKind', 'mappedDocumentKind', 'previousReviewStatus', 'previousReviewerId', 'reviewerId'] as const) {
      const value = details[key];
      if (typeof value === 'string' || value === null) safeDetails[key] = value;
    }
    return {
      eventId: randomUUID(),
      eventName: 'SellerApplicationLifecycleEvent',
      schemaVersion: 1,
      correlationId: currentSellerApplicationCorrelationId() ?? randomUUID(),
      payload: allowlistedDomainEventPayload('SellerApplicationLifecycleEvent', { applicationId, action, actorId, previousStatus, status, occurredAt, ...safeDetails }),
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: occurredAt,
      lockedAt: null,
      publishedAt: null,
      lastError: null,
      createdAt: occurredAt,
    };
  }

  private publicView(app: SellerApplicationDocument) {
    const value = app.toObject();
    delete (value as any).audit;
    delete (value as any).notificationOutbox;
    delete (value as any).domainEventOutbox;
    delete (value as any).documentCleanupOutbox;
    delete (value as any).sensitiveAccessAudit;
    if (Array.isArray((value as any).documentRefs)) {
      (value as any).documentRefs = (value as any).documentRefs.map(({ storageKey, ...document }: Record<string, any>) => ({ ...document, title: document.documentKind ? sellerDocumentTitle(document.documentKind, document.documentTitle) : null }));
    }
    return value;
  }

  private matchesDocumentSignature(buffer: Buffer, mimeType: string): boolean {
    if (
      mimeType === 'application/pdf'
    ) {
      return buffer.subarray(0, 5).toString() === '%PDF-';
    }
    if (
      mimeType === 'image/jpeg'
    ) {
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    if (
      mimeType === 'image/png'
    ) {
      return buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    }
    if (
      mimeType === 'image/webp'
    ) {
      return buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
    }
    return false;
  }

  private async normalizeUploadedImage(file: Express.Multer.File): Promise<{ buffer: Buffer; mimeType: string; width: number; height: number }> {
    const configuredCapacity = Number.parseInt(process.env.SELLER_IMAGE_MAX_CONCURRENT ?? '2', 10);
    if (!Number.isInteger(configuredCapacity) || configuredCapacity < 1 || configuredCapacity > 32) {
      throw new ServiceUnavailableException('Image processing capacity is misconfigured.');
    }
    let image: ReturnType<typeof sharp> | undefined;
    return this.capacity.run('seller-image-normalize', configuredCapacity, async lease => {
      try {
        image = sharp(file.buffer, {
          failOn: 'warning',
          limitInputPixels: 20_000_000,
          sequentialRead: true,
        });
        const metadata = await image.metadata();
        lease.assertActive();
        if (!metadata.width || !metadata.height || metadata.width < 64 || metadata.height < 64) {
          throw new BadRequestException('Image dimensions must be at least 64x64 pixels.');
        }
        if (metadata.width > 8000 || metadata.height > 8000 || metadata.width * metadata.height > 20_000_000) {
          throw new BadRequestException('Image dimensions exceed the safe processing limit.');
        }
        const result = await image
          .rotate()
          .resize({
            width: 3000,
            height: 3000,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 90, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });
        lease.assertActive();
        if (!result.data.length || result.info.width < 1 || result.info.height < 1) {
          throw new BadRequestException('Image could not be normalized.');
        }
        return {
          buffer: result.data,
          mimeType: 'image/jpeg',
          width: result.info.width,
          height: result.info.height,
        };
      } catch (error) {
        lease.assertActive();
        if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) throw error;
        throw new BadRequestException('Image is corrupted, unsupported, or cannot be safely processed.');
      }
    }, 120_000, () => image?.destroy());
  }

  async uploadDocument(userId: string, applicationId: string, file: Express.Multer.File, documentKind: SellerDocumentKind, documentTitle?: string) {
    // Authorization must precede acquiring the shared application mutation lease.
    await this.getApplicant(userId);
    await this.getOwned(applicationId, userId);
    const lease = await this.capacity.acquire('seller-application-mutation:' + applicationId, 1, 120_000);
    if (!lease) {
      throw new ConflictException('Another application document operation is in progress.');
    }
    try {
      lease.assertActive();
      return await this.performUploadDocument(userId, applicationId, file, documentKind, documentTitle, lease);
    } finally {
      await lease.release();
    }
  }

  private async performUploadDocument(userId: string, applicationId: string, file: Express.Multer.File, documentKind: SellerDocumentKind, documentTitle: string | undefined, lease: RedisCapacityLease) {
    await this.getApplicant(userId);
    const app = await this.getOwned(applicationId, userId);
    if (app.retentionCleanupQueued) throw new ConflictException('Application retention expiry is already in progress.');
    if (
      ![
        SellerApplicationStatus.DRAFT,
        SellerApplicationStatus.CONTACT_VERIFICATION_PENDING,
        SellerApplicationStatus.CHANGES_REQUESTED,
      ].includes(app.status)
    ) {
      throw new ConflictException('Documents cannot be changed in the current application state.');
    }
    if (
      !file?.buffer?.length || file.size > 10 * 1024 * 1024
    ) {
      throw new BadRequestException('Invalid document or file exceeds 10 MB.');
    }
    const allowed = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
    if (
      !allowed.has(file.mimetype) || !this.matchesDocumentSignature(file.buffer, file.mimetype)
    ) {
      throw new BadRequestException('Document content does not match an allowed file type.');
    }
    const isImage = file.mimetype.startsWith('image/');
    const normalized = isImage
      ? await this.normalizeUploadedImage(file)
      : { buffer: file.buffer, mimeType: file.mimetype };
    lease.assertActive();
    if (normalized.buffer.length > 10 * 1024 * 1024) {
      throw new BadRequestException('Processed document exceeds the 10 MB storage limit.');
    }
    if (!Object.values(SellerDocumentKind).includes(documentKind)) throw new BadRequestException('A valid documentKind is required.');
    let normalizedDocumentTitle: string | null = null;
    if (documentKind === SellerDocumentKind.OTHER) {
      if (typeof documentTitle !== 'string') throw new BadRequestException('A custom title is required for OTHER documents.');
      try { normalizedDocumentTitle = sellerDocumentTitle(documentKind, documentTitle); }
      catch (error) { throw new BadRequestException(error instanceof Error ? error.message : 'Invalid document title.'); }
    } else if (documentTitle !== undefined && documentTitle !== null && (typeof documentTitle !== 'string' || documentTitle.trim() !== '')) {
      throw new BadRequestException('Custom document titles are only allowed for OTHER documents.');
    }
    const businessType = app.profile?.businessType as SellerBusinessType | undefined;
    // The profile is a partial draft until the applicant selects a supported business type.
    // Validate the persisted value before calling policy helpers: those helpers intentionally
    // throw generic domain errors for unknown enum values, which must never escape as HTTP 500.
    if (!businessType || !Object.values(SellerBusinessType).includes(businessType)) {
      throw new BadRequestException(
        'Select and save a supported businessType in the seller application profile before uploading documents.',
      );
    }
    if (!documentKindsForBusinessType(businessType).includes(documentKind)) {
      throw new BadRequestException('documentKind is not applicable to the selected business type.');
    }
    const failedScanForKind = app.documentRefs.find((item: any) =>
      item.documentKind === documentKind && (documentKind !== SellerDocumentKind.OTHER || item.documentTitle === normalizedDocumentTitle) && item.reviewStatus === SellerDocumentReviewStatus.SCAN_FAILED,
    );
    const previewDocumentForKind = app.documentRefs.find((item: any) =>
      item.documentKind === documentKind && (documentKind !== SellerDocumentKind.OTHER || item.documentTitle === normalizedDocumentTitle) && item.reviewStatus === SellerDocumentReviewStatus.PREVIEW,
    );
    const isImageUpload = normalized.mimeType.startsWith('image/');
    const isPdfUpload = normalized.mimeType === 'application/pdf';
    const contentHash = isImageUpload
      ? createHash('sha256').update(normalized.buffer).digest('hex')
      : null;
    const duplicateImage = contentHash
      ? app.documentRefs.find((item: any) => item.contentHash === contentHash && item.documentKind === documentKind && (documentKind !== SellerDocumentKind.OTHER || item.documentTitle === normalizedDocumentTitle))
      : undefined;
    const failedScanSameCategory = !!failedScanForKind && (
      (isImageUpload && failedScanForKind.mimeType?.startsWith('image/')) ||
      (isPdfUpload && failedScanForKind.mimeType === 'application/pdf')
    );
    const imageCount = app.documentRefs.filter((item: any) =>
      item.mimeType?.startsWith('image/') && item.id !== previewDocumentForKind?.id && !(isImageUpload && item.id === failedScanForKind?.id),
    ).length;
    const pdfCount = app.documentRefs.filter((item: any) =>
      item.mimeType === 'application/pdf' && item.id !== previewDocumentForKind?.id && !(isPdfUpload && item.id === failedScanForKind?.id),
    ).length;

    // Enforce quotas before sending bytes to the scanner. An identical image
    // or a failed scan of the same file category may be replaced in-place.
    if (isImageUpload && !duplicateImage && !failedScanSameCategory && imageCount >= 5) {
      throw new ConflictException('A maximum of 5 images is allowed per seller application.');
    }
    if (isPdfUpload && !failedScanSameCategory && pdfCount >= 2) {
      throw new ConflictException('A maximum of 2 PDF files is allowed per seller application.');
    }

    let scan: { clean: true; engine: string };
    try {
      lease.assertActive();
      scan = await this.malwareScanner.scan(normalized.buffer);
      lease.assertActive();
    } catch (error) {
      if (error instanceof BadRequestException) {
        // A failed replacement must never destroy an existing clean preview.
        // Keep that file intact and record the rejected attempt separately.
        const failedTarget = previewDocumentForKind ? failedScanForKind : (duplicateImage ?? failedScanForKind);
        const hasFailureSlot = !!duplicateImage || !!previewDocumentForKind || failedScanSameCategory || (isImageUpload ? imageCount < 5 : pdfCount < 2);
        if (!hasFailureSlot) {
          throw new ConflictException(isImageUpload
            ? 'A maximum of 5 images is allowed per seller application.'
            : 'A maximum of 2 PDF files is allowed per seller application.');
        }
        const failedDocument = {
          id: failedTarget?.id ?? randomUUID(),
          storageKey: null,
          originalName: file.originalname.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 180),
          mimeType: normalized.mimeType,
          size: normalized.buffer.length,
          uploadedAt: new Date(),
          documentKind,
          documentTitle: normalizedDocumentTitle,
          reviewStatus: SellerDocumentReviewStatus.SCAN_FAILED,
          scanEngine: 'CLAMAV',
          scannedAt: new Date(),
          reviewReason: 'MALWARE_DETECTED',
        };
        if (failedTarget) {
          if (failedTarget.storageKey) {
            app.documentCleanupOutbox.push({ cleanupId: randomUUID(), storageKey: failedTarget.storageKey, status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), createdAt: new Date() });
          }
          app.documentRefs = app.documentRefs.map((item: any) => item.id === failedTarget.id ? failedDocument as any : item);
        } else app.documentRefs.push(failedDocument as any);
        await this.audit(app, 'DOCUMENT_SCAN_FAILED', userId, { documentId: failedDocument.id, documentKind, reason: 'MALWARE_DETECTED' });
        app.domainEventOutbox.push(this.createLifecycleDomainEventOutboxItem(
          app.id, 'DOCUMENT_SCAN_FAILED', userId, app.status, app.status, new Date(), { documentId: failedDocument.id, documentKind },
        ));
        lease.assertActive();
        await app.save();
      }
      throw error;
    }

    // A clean re-upload supersedes any failed scan metadata for this kind.
    if ((duplicateImage || previewDocumentForKind) && failedScanForKind) {
      app.documentRefs = app.documentRefs.filter((item: any) => item.id !== failedScanForKind.id);
    }
    // Identical normalized images replace the existing image instead of
    // consuming another slot. A prior failed scan of this kind is replaceable.
    const duplicate = previewDocumentForKind ?? duplicateImage ?? failedScanForKind;

    lease.assertActive();
    const stored = await this.documentStorage.put(normalized.buffer);
    const document = {
      id: duplicate?.id ?? randomUUID(),
      storageKey: stored.storageKey,
      originalName: file.originalname.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 180),
      mimeType: normalized.mimeType,
      size: normalized.buffer.length,
      uploadedAt: new Date(),
      ...(contentHash ? { contentHash } : {}),
      documentKind,
      documentTitle: normalizedDocumentTitle,
      mappedDocumentKind: null,
      reviewStatus: SellerDocumentReviewStatus.PENDING_REVIEW,
      scanEngine: scan.engine,
      scannedAt: new Date(),
    };
    const previousStorageKey = duplicate?.storageKey;
    if (duplicate) {
      app.documentRefs = app.documentRefs.map((item: any) =>
        item.id === duplicate.id ? document as any : item,
      );
    } else {
      if (document.reviewStatus === SellerDocumentReviewStatus.PENDING_REVIEW) {
        const aggregate = this.toDomain(app);
        aggregate.addDocument(document);
      }
      app.documentRefs.push(document as any);
    }
    if (previousStorageKey && previousStorageKey !== stored.storageKey) {
      app.documentCleanupOutbox.push({ cleanupId: randomUUID(), storageKey: previousStorageKey, status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), createdAt: new Date() });
    }
    try {
      await this.audit(app, duplicate ? 'DOCUMENT_REPLACED' : 'DOCUMENT_UPLOADED', userId, {
        documentId: document.id,
        mimeType: document.mimeType,
        size: document.size,
        ...(contentHash ? { contentHash } : {}),
      });
      app.domainEventOutbox.push(this.createLifecycleDomainEventOutboxItem(
        app.id, duplicate ? 'DOCUMENT_REPLACED' : 'DOCUMENT_UPLOADED', userId, app.status, app.status, new Date(),
        { documentId: document.id, documentKind: document.documentKind ?? null },
      ));
      lease.assertActive();
      await app.save();
    } catch (error) {
      // The private blob is created before the Mongo document commit. Any
      // audit or persistence failure must remove that unreferenced encrypted blob.
      await this.documentStorage.delete(stored.storageKey);
      throw error;
    }
    return {
      id: document.id,
      originalName: document.originalName,
      mimeType: document.mimeType,
      size: document.size,
      uploadedAt: document.uploadedAt,
      replacedDuplicate: Boolean(duplicate),
      imageCount: app.documentRefs.filter((item: any) => item.mimeType?.startsWith('image/')).length,
      imageLimit: 5,
      scanStatus: 'CLEAN',
      reviewStatus: document.reviewStatus,
      documentKind: document.documentKind,
      documentTitle: normalizedDocumentTitle,
      title: sellerDocumentTitle(document.documentKind, normalizedDocumentTitle),
    };
  }

  private async recordSensitiveAccess(
    app: SellerApplicationDocument,
    actorId: string,
    operation: SellerDocumentAccessOperation,
    documentId: string | null = null,
    outcome: SellerDocumentAccessOutcome = SellerDocumentAccessOutcome.SUCCESS,
  ): Promise<void> {
    await this.accessAuditModel.create({
      applicationId: app.id,
      actorId,
      operation,
      documentId,
      outcome,
      occurredAt: new Date(),
    });
  }

  private async readDocument(app: SellerApplicationDocument, documentId: string, actorId: string, operation: SellerDocumentAccessOperation.APPLICANT_DOCUMENT_DOWNLOAD | SellerDocumentAccessOperation.ADMIN_DOCUMENT_DOWNLOAD) {
    try {
      const document = app.documentRefs.find(item => item.id === documentId);
      if (!document) throw new NotFoundException('Document not found.');
      if (document.reviewStatus === SellerDocumentReviewStatus.PENDING_SCAN || document.reviewStatus === SellerDocumentReviewStatus.SCAN_FAILED) {
        throw new ConflictException('Document is quarantined or has not completed malware scanning.');
      }
      if (!document.storageKey) throw new ConflictException('This document has no clean stored copy.');
      const buffer = await this.documentStorage.get(document.storageKey);
      await this.recordSensitiveAccess(app, actorId, operation, documentId, SellerDocumentAccessOutcome.SUCCESS);
      return { buffer, originalName: document.originalName, mimeType: document.mimeType };
    } catch (error) {
      await this.recordSensitiveAccess(app, actorId, operation, documentId, error instanceof NotFoundException ? SellerDocumentAccessOutcome.NOT_FOUND : error instanceof ConflictException ? SellerDocumentAccessOutcome.DENIED : SellerDocumentAccessOutcome.FAILED);
      throw error;
    }
  }

  async getApplicantDocument(userId: string, applicationId: string, documentId: string) {
    const app = await this.model.findById(applicationId);
    if (!app || app.applicantUserId !== userId) {
      if (app) await this.recordSensitiveAccess(app, userId, SellerDocumentAccessOperation.APPLICANT_DOCUMENT_DOWNLOAD, documentId, SellerDocumentAccessOutcome.DENIED);
      throw new NotFoundException('Seller application not found.');
    }
    return this.readDocument(app, documentId, userId, SellerDocumentAccessOperation.APPLICANT_DOCUMENT_DOWNLOAD);
  }

  async getAdminDocument(actorId: string, applicationId: string, documentId: string) {
    const app = await this.model.findById(applicationId);
    if (!app) throw new NotFoundException('Seller application not found.');
    let reviewer;
    try {
      reviewer = await this.assertReviewer(actorId);
    } catch (error) {
      await this.recordSensitiveAccess(app, actorId, SellerDocumentAccessOperation.ADMIN_DOCUMENT_DOWNLOAD, documentId, SellerDocumentAccessOutcome.DENIED);
      throw error;
    }
    if (app.status === SellerApplicationStatus.DRAFT && reviewer.getRole().getValue() !== UserRole.DEVELOPER) {
      await this.recordSensitiveAccess(app, actorId, SellerDocumentAccessOperation.ADMIN_DOCUMENT_DOWNLOAD, documentId, SellerDocumentAccessOutcome.DENIED);
      throw new NotFoundException('Seller application not found.');
    }
    return this.readDocument(app, documentId, actorId, SellerDocumentAccessOperation.ADMIN_DOCUMENT_DOWNLOAD);
  }

  async getVerificationRequirements(userId: string, applicationId: string) {
    const app = await this.getOwned(applicationId, userId);
    let required: SellerDocumentKind[] = [];
    if (app.profile?.businessType && Object.values(SellerBusinessType).includes(app.profile.businessType as SellerBusinessType)) {
      required = requiredDocumentKindsForBusinessType(app.profile.businessType as SellerBusinessType);
    }
    let profileValid = false;
    try { validateSellerApplicationProfile(app.profile); profileValid = true; } catch { profileValid = false; }
    const documents = (app.documentRefs ?? []).map((doc: any) => ({
      id: doc.id,
      documentKind: doc.documentKind ?? null,
      documentTitle: doc.documentKind === SellerDocumentKind.OTHER ? doc.documentTitle ?? null : null,
      title: doc.documentKind ? sellerDocumentTitle(doc.documentKind, doc.documentTitle) : null,
      mappedDocumentKind: doc.mappedDocumentKind ?? null,
      reviewStatus: doc.reviewStatus ?? SellerDocumentReviewStatus.PENDING_SCAN,
      scannedAt: doc.scannedAt ?? null,
      reviewReason: doc.reviewReason ?? null,
    }));
    const allowedDocumentKinds = new Set(
      app.profile?.businessType && Object.values(SellerBusinessType).includes(app.profile.businessType as SellerBusinessType)
        ? documentKindsForBusinessType(app.profile.businessType as SellerBusinessType)
        : [],
    );
    const incompatibleDocuments = documents.filter(doc => doc.documentKind && !allowedDocumentKinds.has(doc.documentKind));
    const incompatibleDocumentIds = incompatibleDocuments.map(doc => doc.id);
    const missingDocuments = required.filter(kind => !documents.some(doc =>
      doc.documentKind === kind && [SellerDocumentReviewStatus.PENDING_REVIEW, SellerDocumentReviewStatus.APPROVED].includes(doc.reviewStatus),
    ));
    const pendingMappingDocumentIds = documents.filter(doc => doc.documentKind === SellerDocumentKind.OTHER && !doc.mappedDocumentKind && doc.reviewStatus === SellerDocumentReviewStatus.PENDING_REVIEW && doc.scannedAt && (app.documentRefs ?? []).some((raw: any) => raw.id === doc.id && typeof raw.storageKey === 'string' && raw.storageKey.length > 0)).map(doc => doc.id);
    const scanProblemDocumentIds = documents.filter(doc => !doc.scannedAt || doc.reviewStatus === SellerDocumentReviewStatus.PENDING_SCAN || doc.reviewStatus === SellerDocumentReviewStatus.SCAN_FAILED).map(doc => doc.id);
    const previewDocumentIds = documents.filter(doc => doc.reviewStatus === SellerDocumentReviewStatus.PREVIEW).map(doc => doc.id);
    const missingApprovedKinds = required.filter(kind => !documents.some(doc =>
      (doc.documentKind === kind || (doc.documentKind === SellerDocumentKind.OTHER && doc.mappedDocumentKind === kind)) && doc.reviewStatus === SellerDocumentReviewStatus.APPROVED,
    ));
    const unapprovedDocumentIds = documents.filter(doc => doc.reviewStatus !== SellerDocumentReviewStatus.APPROVED).map(doc => doc.id);
    return {
      businessType: app.profile?.businessType ?? null,
      requiredDocuments: required,
      missingDocuments,
      pendingMappingDocumentIds,
      unapprovedDocuments: unapprovedDocumentIds,
      profileValid,
      readyForSubmission: profileValid && required.length > 0 && missingDocuments.length <= pendingMappingDocumentIds.length && scanProblemDocumentIds.length === 0 && previewDocumentIds.length === 0 && incompatibleDocumentIds.length === 0,
      scanProblemDocumentIds,
      previewDocumentIds,
      incompatibleDocuments,
      incompatibleDocumentIds,
      readyForApplicationApproval: profileValid && required.length > 0 && missingApprovedKinds.length === 0 && unapprovedDocumentIds.length === 0 && scanProblemDocumentIds.length === 0 && incompatibleDocumentIds.length === 0,
      unapprovedDocumentIds,
      documents,
    };
  }

  async reviewDocument(actorId: string, applicationId: string, documentId: string, decision: 'APPROVED' | 'REJECTED', reason?: string, acceptedAsKind?: SellerDocumentKind) {
    await this.assertReviewer(actorId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      if (!['APPROVED', 'REJECTED'].includes(decision)) throw new BadRequestException('Invalid document review decision.');
      const app = await this.model.findById(applicationId);
      if (!app) throw new NotFoundException('Seller application not found.');
      await this.assertReviewOwnership(actorId, app);
      if (![SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW].includes(app.status)) throw new ConflictException('Documents can only be reviewed after the application is submitted.');
      const document = app.documentRefs.find((item: any) => item.id === documentId) as any;
      if (!document) throw new NotFoundException('Document not found.');
      if (document.reviewStatus !== SellerDocumentReviewStatus.PENDING_REVIEW) throw new ConflictException('Document is not awaiting review.');
      if (reason !== undefined && typeof reason !== 'string') throw new BadRequestException('Document review reason must be a string.');
      const safeReason = reason?.trim() ? sanitizeDecisionReason(reason.trim()).slice(0, 1000) : null;
      if (decision === 'REJECTED' && !safeReason) throw new BadRequestException('A rejection reason is required.');
      if (acceptedAsKind !== undefined) {
        if (decision !== 'APPROVED' || document.documentKind !== SellerDocumentKind.OTHER) throw new BadRequestException('Only an approved OTHER document can be mapped to a required document kind.');
        let requiredKinds: SellerDocumentKind[];
        try { requiredKinds = requiredDocumentKindsForBusinessType(app.profile.businessType as SellerBusinessType); } catch { throw new ConflictException('Application business type is not valid for document mapping.'); }
        if (!requiredKinds.includes(acceptedAsKind)) throw new BadRequestException('OTHER documents can only be mapped to a required kind for the selected business type.');
        const alreadySatisfied = app.documentRefs.some((item: any) => item.id !== documentId && ![SellerDocumentReviewStatus.REJECTED, SellerDocumentReviewStatus.SCAN_FAILED, SellerDocumentReviewStatus.PREVIEW].includes(item.reviewStatus) && (item.documentKind === acceptedAsKind || (item.documentKind === SellerDocumentKind.OTHER && item.mappedDocumentKind === acceptedAsKind)));
        if (alreadySatisfied) throw new ConflictException('Another non-rejected document is already assigned to this required document kind.');
      } else if (document.documentKind === SellerDocumentKind.OTHER && decision === 'APPROVED') { document.mappedDocumentKind = null; }
      if (document.documentKind !== SellerDocumentKind.OTHER && acceptedAsKind !== undefined) throw new BadRequestException('Only OTHER documents may be mapped to a required document kind.');
      document.mappedDocumentKind = acceptedAsKind ?? (decision === 'REJECTED' ? null : document.mappedDocumentKind ?? null);
      document.reviewStatus = decision === 'APPROVED' ? SellerDocumentReviewStatus.APPROVED : SellerDocumentReviewStatus.REJECTED;
      document.reviewReason = safeReason;
      document.reviewedBy = actorId;
      document.reviewedAt = new Date();
      await this.audit(app, 'DOCUMENT_REVIEWED', actorId, { documentId, decision, reason: safeReason });
      const reviewedAt = document.reviewedAt ?? new Date();
      app.domainEventOutbox.push(this.createLifecycleDomainEventOutboxItem(
        app.id, 'DOCUMENT_REVIEWED', actorId, app.status, app.status, reviewedAt,
        { documentId, decision, documentKind: document.documentKind ?? null, mappedDocumentKind: document.mappedDocumentKind ?? null },
      ));
      lease.assertActive();
      await app.save();
      return { documentId, reviewStatus: document.reviewStatus, documentKind: document.documentKind, documentTitle: document.documentKind === SellerDocumentKind.OTHER ? document.documentTitle ?? null : null, title: document.documentKind ? sellerDocumentTitle(document.documentKind, document.documentTitle) : null, mappedDocumentKind: document.mappedDocumentKind ?? null };
    });
  }

  async returnApplicantDocumentToPreview(userId: string, applicationId: string, documentId: string) {
    await this.getApplicant(userId);
    await this.getOwned(applicationId, userId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      const app = await this.getOwned(applicationId, userId);
      if (app.retentionCleanupQueued) throw new ConflictException('Application retention expiry is already in progress.');
      if (![SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW, SellerApplicationStatus.CHANGES_REQUESTED].includes(app.status)) {
        throw new ConflictException('Only a submitted application awaiting review or applicant changes can return a document to preview.');
      }
      const document = app.documentRefs.find(item => item.id === documentId);
      if (!document) throw new NotFoundException('Document not found.');
      if (![SellerDocumentReviewStatus.PENDING_REVIEW, SellerDocumentReviewStatus.APPROVED, SellerDocumentReviewStatus.REJECTED].includes(document.reviewStatus)) {
        throw new ConflictException('Only a previously submitted and scanned document can return to preview.');
      }
      if (!document.storageKey || !document.scannedAt) {
        throw new ConflictException('The document has no verified clean stored copy and cannot be edited.');
      }

      const now = new Date();
      const previousApplicationStatus = app.status;
      const previousApplicationReviewerId = app.reviewOwnerId ?? null;
      const reviewerAssignmentCleared = Boolean(previousApplicationReviewerId);
      const applicationReopened = [SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW].includes(previousApplicationStatus);
      const previousReview = {
        reviewStatus: document.reviewStatus,
        reviewedBy: document.reviewedBy ?? null,
        reviewedAt: document.reviewedAt ?? null,
        reviewReason: document.reviewReason ?? null,
      };
      document.reviewStatus = SellerDocumentReviewStatus.PREVIEW;
      document.mappedDocumentKind = null;
      document.reviewReason = null;
      document.reviewedBy = null;
      document.reviewedAt = null;
      if ([SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW].includes(app.status)) {
        app.status = SellerApplicationStatus.CHANGES_REQUESTED;
        app.reviewOwnerId = null;
        app.reviewAssignedAt = null;
        app.reviewStartedAt = null;
        app.reviewCompletedAt = now;
        app.statusChangedAt = now;
      }
      app.revision += 1;
      await this.audit(app, 'APPLICANT_DOCUMENT_RETURNED_TO_PREVIEW', userId, {
        documentId,
        previousReviewStatus: previousReview.reviewStatus,
        previousDocumentReviewerId: previousReview.reviewedBy,
        previousApplicationReviewerId,
        previousReviewedAt: previousReview.reviewedAt,
        previousReviewReason: previousReview.reviewReason,
        applicationStatusChanged: app.status !== previousApplicationStatus,
        reviewerAssignmentCleared,
      });
      app.domainEventOutbox.push(this.createLifecycleDomainEventOutboxItem(
        app.id, 'APPLICANT_DOCUMENT_RETURNED_TO_PREVIEW', userId, previousApplicationStatus, app.status, now,
        { documentId, previousReviewStatus: previousReview.reviewStatus },
      ));
      lease.assertActive();
      await app.save();
      return {
        applicationId: app.id,
        documentId,
        documentStatus: SellerDocumentReviewStatus.PREVIEW,
        applicationStatus: app.status,
        reviewerAssignmentCleared,
        applicationReopened,
      };
    });
  }

  async deleteApplicantDocument(userId: string, applicationId: string, documentId: string) {
    await this.getApplicant(userId);
    await this.getOwned(applicationId, userId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      const app = await this.getOwned(applicationId, userId);
      if (app.retentionCleanupQueued) throw new ConflictException('Application retention expiry is already in progress.');
      if (![SellerApplicationStatus.DRAFT, SellerApplicationStatus.CONTACT_VERIFICATION_PENDING, SellerApplicationStatus.CHANGES_REQUESTED, SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW].includes(app.status)) {
        throw new ConflictException('Documents cannot be changed in the current application state.');
      }
      const previousApplicationStatus = app.status;
      const previousReviewerId = app.reviewOwnerId ?? null;
      if ([SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW].includes(app.status)) {
        app.status = SellerApplicationStatus.CHANGES_REQUESTED;
        app.reviewOwnerId = null;
        app.reviewAssignedAt = null;
        app.reviewStartedAt = null;
        app.reviewCompletedAt = new Date();
        app.statusChangedAt = new Date();
      }
      const document = app.documentRefs.find(item => item.id === documentId);
      if (!document) throw new NotFoundException('Document not found.');
      if (document.storageKey) this.toDomain(app).removeDocument(documentId);
      app.documentRefs = app.documentRefs.filter(item => item.id !== documentId);
      if (document.storageKey) {
        app.documentCleanupOutbox.push({ cleanupId: randomUUID(), storageKey: document.storageKey, status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), createdAt: new Date() });
      }
      await this.audit(app, 'DOCUMENT_REMOVED', userId, { documentId, previousApplicationStatus, previousReviewerId, applicationStatusChanged: previousApplicationStatus !== app.status });
      app.domainEventOutbox.push(this.createLifecycleDomainEventOutboxItem(
        app.id, 'DOCUMENT_REMOVED', userId, previousApplicationStatus, app.status, new Date(),
        { documentId },
      ));
      lease.assertActive();
      await app.save();
      return {
        deleted: true,
        documentId,
        cleanupPending: Boolean(document.storageKey),
        applicationStatus: app.status,
        reviewerAssignmentCleared: Boolean(previousReviewerId),
      };
    });
  }

  async requestContactOtp(
    userId: string,
    applicationId: string,
    requestedChannel?: 'EMAIL' | 'SMS',
    purpose: 'CONTACT_VERIFICATION' | 'SELLER_ACTIVATION' = 'CONTACT_VERIFICATION',
  ) {
    await this.getApplicant(userId);
    await this.getOwned(applicationId, userId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      const user = await this.getApplicant(userId);
      const app = await this.getOwned(applicationId, userId);
      if (app.retentionCleanupQueued) throw new ConflictException('Application retention expiry is already in progress.');
      const eligibleStatuses = purpose === 'SELLER_ACTIVATION'
        ? [SellerApplicationStatus.APPROVED_ACTIVATION_PENDING]
        : [SellerApplicationStatus.DRAFT, SellerApplicationStatus.CONTACT_VERIFICATION_PENDING, SellerApplicationStatus.CHANGES_REQUESTED];
      if (!eligibleStatuses.includes(app.status)) throw new ConflictException('Application is not eligible for this OTP purpose in its current state.');
      if (purpose === 'SELLER_ACTIVATION' && (!app.activationExpiresAt || app.activationExpiresAt.getTime() <= Date.now())) {
        throw new ConflictException('Seller activation is expired or unavailable.');
      }
      lease.assertActive();
      const email = user.getEmail()?.getValue();
      const phone = user.getPhonenumber()?.getValue();
      const priority = (process.env.SELLER_CONTACT_PRIORITY ?? 'EMAIL').toUpperCase();
      let channel: 'EMAIL' | 'SMS' | null = requestedChannel ?? null;
      if (!channel) channel = priority === 'SMS' ? (phone ? 'SMS' : email ? 'EMAIL' : null) : (email ? 'EMAIL' : phone ? 'SMS' : null);
      const selectedChannel = channel;
      if (!selectedChannel) throw new BadRequestException('No verified contact method is available.');
      const target = selectedChannel === 'EMAIL' ? email : phone;
      if (typeof target !== 'string' || target.length === 0) throw new BadRequestException('No verified contact method is available for the selected channel.');

      const rateLimitKey = 'seller-application:' + purpose.toLowerCase() + ':otp:rate:' + userId;
      let requestCount: number;
      try {
        requestCount = Number(await this.redis.eval(
          "local count = redis.call('INCR', KEYS[1]); if count == 1 then redis.call('EXPIRE', KEYS[1], 60) end; return count",
          1, rateLimitKey,
        ));
      } catch {
        throw new ServiceUnavailableException('Verification service is temporarily unavailable.');
      }
      if (requestCount > 3) throw new HttpException('Too many seller application verification requests. Try again later.', HttpStatus.TOO_MANY_REQUESTS);

      const requestId = randomUUID();
      const code = randomInt(100000, 1000000).toString();
      const key = 'seller-application:otp:' + requestId;
      try {
        const result = await this.redis.multi()
          .hset(key,
            'userId', userId,
            'applicationId', applicationId,
            'purpose', purpose,
            'target', target,
            'channel', selectedChannel,
            'hash', otpHash(purpose, applicationId, userId, target, code),
            'attempts', '0',
          )
          .expire(key, OTP_TTL)
          .exec();
        if (!result || result.some(([error]) => error !== null)) throw new Error('OTP challenge persistence failed.');
      } catch {
        await this.redis.del(key).catch(() => undefined);
        throw new ServiceUnavailableException('Verification service is temporarily unavailable.');
      }

      const previousStatus = app.status;
      if (purpose === 'CONTACT_VERIFICATION') {
        const aggregate = this.toDomain(app);
        aggregate.requestContactVerification(selectedChannel);
        app.status = aggregate.getStatus();
        app.statusChangedAt = new Date();
        if (app.status !== previousStatus) {
          app.domainEventOutbox.push(this.createLifecycleDomainEventOutboxItem(
            app.id, 'CONTACT_VERIFICATION_REQUESTED', userId, previousStatus, app.status, app.statusChangedAt,
          ));
        }
      }
      try {
        lease.assertActive();
        await this.audit(app, 'CONTACT_OTP_DISPATCH_ATTEMPTED', userId, { channel: selectedChannel, purpose });
      } catch (error) {
        await this.redis.del(key).catch(() => undefined);
        throw error;
      }
      try {
        lease.assertActive();
        if (selectedChannel === 'EMAIL') {
          await this.notifications.sendEmailStrict(target, purpose === 'SELLER_ACTIVATION' ? 'Seller activation verification' : 'Seller application verification', 'Your verification code is: ' + code);
        } else {
          await this.notifications.sendSmsStrict(target, 'Your verification code is: ' + code);
        }
      } catch (error) {
        await this.redis.del(key).catch(() => undefined);
        throw error;
      }
      try {
        lease.assertActive();
        await app.save();
      } catch (error) {
        await this.redis.del(key).catch(() => undefined);
        throw error;
      }
      return { requestId, channel: selectedChannel, expiresInSeconds: OTP_TTL, message: 'Verification code sent.' };
    });
  }

  private async consumeOtp(
    userId: string,
    applicationId: string,
    requestId: string,
    code: string,
    expectedPurpose: 'CONTACT_VERIFICATION' | 'SELLER_ACTIVATION',
  ): Promise<{ channel: 'EMAIL' | 'SMS'; target: string }> {
    const key = 'seller-application:otp:' + requestId;
    let raw: Record<string, string>;
    try {
      raw = await this.redis.hgetall(key);
    } catch {
      throw new ServiceUnavailableException('Verification service is temporarily unavailable.');
    }
    if (
      raw.userId !== userId ||
      raw.applicationId !== applicationId ||
      raw.purpose !== expectedPurpose ||
      !raw.hash ||
      !raw.target ||
      (raw.channel !== 'EMAIL' && raw.channel !== 'SMS')
    ) {
      throw new UnauthorizedException('Verification challenge is invalid or expired.');
    }
    const supplied = otpHash(expectedPurpose, applicationId, userId, raw.target, code);
    let result: unknown;
    try {
      result = await this.redis.eval(`local h=redis.call('HGET',KEYS[1],'hash'); if not h then return -1 end
      local a=tonumber(redis.call('HGET',KEYS[1],'attempts') or '0'); if a>=5 then redis.call('DEL',KEYS[1]); return 0 end
      local x = ARGV[1]
      local ok = 1
      if string.len(h) ~= 64 or string.len(x) ~= 64 then
        ok = 0
      else
        for i = 1, 64 do
          if string.byte(h, i) ~= string.byte(x, i) then
            ok = 0
          end
        end
      end
      if ok==1 then redis.call('DEL',KEYS[1]); return 1 end
      a=redis.call('HINCRBY',KEYS[1],'attempts',1); if a>=5 then redis.call('DEL',KEYS[1]) end; return 0`, 1, key, supplied);
    } catch {
      throw new ServiceUnavailableException('Verification service is temporarily unavailable.');
    }
    if (
      Number(result) !== 1
    ) {
      throw new UnauthorizedException('Verification code is invalid, expired, or already used.');
    }
    return { channel: raw.channel, target: raw.target };
  }

  async submit(userId: string, applicationId: string, requestId: string, code: string) {
    await this.getApplicant(userId);
    await this.getOwned(applicationId, userId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      lease.assertActive();
      return this.performSubmit(userId, applicationId, requestId, code, lease);
    });
  }

  private async performSubmit(userId: string, applicationId: string, requestId: string, code: string, lease: RedisCapacityLease) {
    const app = await this.getOwned(applicationId, userId);
    if (app.retentionCleanupQueued) throw new ConflictException('Application retention expiry is already in progress.');
    if (
      ![
        SellerApplicationStatus.DRAFT,
        SellerApplicationStatus.CHANGES_REQUESTED,
        SellerApplicationStatus.CONTACT_VERIFICATION_PENDING,
      ].includes(app.status)
    ) {
      throw new ConflictException('Application cannot be submitted in its current state.');
    }
    let requiredDocuments: SellerDocumentKind[];
    try {
      validateSellerApplicationProfile(app.profile);
      requiredDocuments = requiredSellerDocuments(app.profile);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Application profile is incomplete.');
    }
    const allowedDocumentKinds = new Set(documentKindsForBusinessType(app.profile.businessType as SellerBusinessType));
    const incompatibleDocuments = (app.documentRefs ?? []).filter((doc: any) => !allowedDocumentKinds.has(doc.documentKind));
    if (incompatibleDocuments.length) {
      throw new BadRequestException({ message: 'Remove documents that do not match the selected business type.', documentIds: incompatibleDocuments.map((doc: any) => doc.id) });
    }
    const scanProblemDocuments = (app.documentRefs ?? []).filter((doc: any) =>
      doc.reviewStatus === SellerDocumentReviewStatus.PENDING_SCAN || doc.reviewStatus === SellerDocumentReviewStatus.SCAN_FAILED || !doc.scannedAt,
    );
    if (scanProblemDocuments.length) {
      throw new BadRequestException({ message: 'Every uploaded document must complete a clean malware scan before submission. Remove or replace quarantined documents.', documentIds: scanProblemDocuments.map((doc: any) => doc.id) });
    }
    const previewDocuments = (app.documentRefs ?? []).filter((doc: any) => doc.reviewStatus === SellerDocumentReviewStatus.PREVIEW);
    if (previewDocuments.length) {
      throw new BadRequestException({ message: 'Preview documents must be replaced or removed before submission.', documentIds: previewDocuments.map((doc: any) => doc.id) });
    }
    const cleanDocuments = (app.documentRefs ?? []).filter((doc: any) =>
      doc.scannedAt && [SellerDocumentReviewStatus.PENDING_REVIEW, SellerDocumentReviewStatus.APPROVED].includes(doc.reviewStatus),
    );
    const missingDocuments = requiredDocuments.filter(kind =>
      !cleanDocuments.some((doc: any) => doc.documentKind === kind && doc.reviewStatus !== SellerDocumentReviewStatus.REJECTED),
    );
    const pendingMappingDocuments = (app.documentRefs ?? []).filter((doc: any) => doc.documentKind === SellerDocumentKind.OTHER && !doc.mappedDocumentKind && doc.reviewStatus === SellerDocumentReviewStatus.PENDING_REVIEW && doc.scannedAt && typeof doc.storageKey === 'string' && doc.storageKey.length > 0);
    if (missingDocuments.length > pendingMappingDocuments.length) {
      throw new BadRequestException({ message: 'Required documents are missing. Upload the missing document kinds or provide enough titled OTHER documents for reviewer mapping after submission.', missingDocuments, pendingMappingDocumentIds: pendingMappingDocuments.map((doc: any) => doc.id) });
    }
    // Profile and required documents are validated before the one-time OTP is consumed.
    lease.assertActive();
    const proof = await this.consumeOtp(userId, applicationId, requestId, code, 'CONTACT_VERIFICATION');
    lease.assertActive();
    const aggregate = this.toDomain(app);
    aggregate.verifyContact(proof.channel, proof.target);
    aggregate.submitForReview();
    this.queueDomainEvents(app, aggregate, userId);
    app.businessType = app.profile.businessType as SellerBusinessType;
    app.verifiedChannel = proof.channel;
    app.verifiedContact = proof.target;
    app.decisionActorId = null;
    app.decisionActorType = null;
    app.decisionReason = null;
    app.decidedAt = null;
    app.reviewOwnerId = null;
    app.status = aggregate.getStatus();
    app.statusChangedAt = new Date();
    app.lastActivityAt = app.statusChangedAt;
    app.submittedAt = aggregate.toPrimitives().submittedAt;
    app.revision = aggregate.toPrimitives().revision;
    await this.audit(app, 'SUBMITTED', userId, { revision: app.revision, channel: proof.channel });
    lease.assertActive();
    await app.save();
    return this.publicView(app);
  }

  async getMyApplication(userId: string, applicationId: string) {
    const app = await this.getOwned(applicationId, userId);
    return this.publicView(app);
  }

  async cancelMyApplication(userId: string, applicationId: string) {
    await this.getApplicant(userId);
    await this.getOwned(applicationId, userId);

    // Layer a user-scoped Redis limit over the route-level IP throttle. This
    // remains effective when a client rotates IP addresses.
    const rateLimitKey = 'seller-application:cancel-rate:' + userId;
    const attempts = Number(await this.redis.eval(
      "local current = redis.call('INCR', KEYS[1]); if current == 1 then redis.call('EXPIRE', KEYS[1], 600) end; return current",
      1,
      rateLimitKey,
    ));
    if (attempts > 5) {
      throw new HttpException('Too many cancellation attempts. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }

    // Cancellation shares the same cross-replica mutation lease as upload,
    // delete, profile edits, preview restoration and submission.
    const mutationLease = await this.capacity.acquire('seller-application-mutation:' + applicationId, 1, 300_000);
    if (!mutationLease) throw new ConflictException('Another application operation is in progress. Please retry shortly.');

    const activationLockKey = 'seller-activation:lock:' + applicationId;
    const activationLockToken = randomUUID();
    let activationLockAcquired = false;
    try {
      const activationLock = await this.redis.set(activationLockKey, activationLockToken, 'EX', 120, 'NX');
      if (activationLock !== 'OK') {
        throw new ConflictException('Seller activation is currently being processed and cannot be cancelled yet.');
      }
      activationLockAcquired = true;

      const now = new Date();
      const app = await this.getOwned(applicationId, userId);
      if (app.retentionCleanupQueued) throw new ConflictException('Application retention expiry is already in progress.');
      const currentStatus = app.status;
      mutationLease.assertActive();

      if (currentStatus === SellerApplicationStatus.DRAFT) {
        await this.audit(app, 'CANCELLED_BY_APPLICANT', userId, { previousStatus: currentStatus, draftDeletion: true });
        // A draft has no retained business history. Detach it atomically and
        // queue private-file deletion; the shared finalizer removes the record
        // only after encrypted storage cleanup succeeds.
        const cleanupItems = (app.documentRefs ?? [])
          .filter((document: any) => typeof document.storageKey === 'string' && document.storageKey.length > 0)
          .map((document: any) => ({
            cleanupId: randomUUID(),
            storageKey: document.storageKey,
            status: 'PENDING',
            attempts: 0,
            nextAttemptAt: now,
            createdAt: now,
          }));
        const hasPendingCleanup = cleanupItems.length > 0 || (app.documentCleanupOutbox ?? []).some((item: any) =>
          ['PENDING', 'PROCESSING', 'FAILED'].includes(item.status),
        );
        mutationLease.assertActive();
        const queued = await this.model.findOneAndUpdate(
          {
            _id: app._id,
            applicantUserId: userId,
            status: SellerApplicationStatus.DRAFT,
            __v: app.__v,
            retentionCleanupQueued: { $ne: true },
          },
          {
            $set: {
              profile: {},
              businessType: null,
              documentRefs: [],
              audit: [],
              verifiedChannel: null,
              verifiedContact: null,
              notificationOutbox: [],
              retentionCleanupQueued: true,
              lastActivityAt: now,
              statusChangedAt: now,
            },
            $inc: { __v: 1 },
            $push: {
              domainEventOutbox: this.createLifecycleDomainEventOutboxItem(
                app.id, 'CANCELLED_BY_APPLICANT', userId, currentStatus,
                'DRAFT_DELETION_QUEUED', now,
              ),
              ...(cleanupItems.length ? { documentCleanupOutbox: { $each: cleanupItems } } : {}),
            },
          },
          { returnDocument: 'after' },
        );
        if (!queued) throw new ConflictException('The draft changed while it was being deleted. Please retry.');
        // Keep the minimal tombstone until both private-file cleanup and the
        // cancellation event have completed. The existing bounded background
        // finalizer performs the eventual deletion; never erase an unpublished
        // outbox item in the request path.
        return {
          applicationId: app.id,
          status: 'DRAFT_DELETION_PENDING',
          deleted: false,
          documentCleanupPending: hasPendingCleanup || cleanupItems.length > 0,
          domainEventPending: true,
        };
      }

      const cancellableStatuses = [
        SellerApplicationStatus.CONTACT_VERIFICATION_PENDING,
        SellerApplicationStatus.PENDING_REVIEW,
        SellerApplicationStatus.IN_REVIEW,
        SellerApplicationStatus.CHANGES_REQUESTED,
        SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
        SellerApplicationStatus.ACTIVATION_IN_PROGRESS,
        SellerApplicationStatus.DECLINED,
        SellerApplicationStatus.EXPIRED,
      ];
      if (!cancellableStatuses.includes(currentStatus)) {
        if (currentStatus === SellerApplicationStatus.REJECTED) {
          throw new ConflictException('A rejected application cannot be cancelled or deleted by its applicant.');
        }
        throw new ConflictException('This application is already completed, cancelled, or cannot be cancelled in its current state.');
      }

      await this.audit(app, 'CANCELLED_BY_APPLICANT', userId, { previousStatus: currentStatus });
      if ((app.notificationOutbox ?? []).some((event: any) => event.status === 'PROCESSING')) {
        throw new ConflictException('A notification is currently being delivered. Retry cancellation shortly.');
      }
      const removedDocuments = [...(app.documentRefs ?? [])];
      const cancelledNotificationCount = (app.notificationOutbox ?? []).filter((event: any) => event.status !== 'DELIVERED' && event.status !== 'CANCELLED').length;
      const notificationHistory = (app.notificationOutbox ?? []).map((event: any) => {
        const plain = typeof event.toObject === 'function' ? event.toObject() : { ...event };
        return plain.status === 'DELIVERED' || plain.status === 'CANCELLED'
          ? plain
          : { ...plain, status: 'CANCELLED', lockedAt: null, lastError: 'CANCELLED_BY_APPLICANT' };
      });
      const hasPendingCleanup = (app.documentCleanupOutbox ?? []).some((item: any) =>
        ['PENDING', 'PROCESSING', 'FAILED'].includes(item.status),
      );
      const cleanupItems = removedDocuments
        .filter((document: any) => typeof document.storageKey === 'string' && document.storageKey.length > 0)
        .map((document: any) => ({
          cleanupId: randomUUID(),
          storageKey: document.storageKey as string,
          status: 'PENDING',
          attempts: 0,
          nextAttemptAt: now,
          createdAt: now,
        }));

      // Compare-and-set version/status prevents a concurrent decision or retention
      // cleanup from being overwritten. Preserve redacted operational history.
      mutationLease.assertActive();
      const cancelled = await this.model.findOneAndUpdate(
        {
          _id: app._id,
          applicantUserId: userId,
          status: currentStatus,
          __v: app.__v,
          retentionCleanupQueued: { $ne: true },
        },
        {
          $set: {
            status: SellerApplicationStatus.CANCELLED_BY_APPLICANT,
            isCurrent: false,
            cancelledAt: now,
            profile: {},
            businessType: null,
            documentRefs: [],
            verifiedChannel: null,
            verifiedContact: null,
            reviewOwnerId: null,
            decisionActorId: null,
            decisionActorType: null,
            decisionReason: null,
            decidedAt: null,
            activationExpiresAt: null,
            activationApprovedBy: null,
            activatedAt: null,
            notificationOutbox: notificationHistory,
            lastActivityAt: now,
            statusChangedAt: now,
            sensitiveAccessAudit: [],
          },
          $inc: { __v: 1 },
          $push: {
            audit: { action: 'CANCELLED_BY_APPLICANT', actorId: userId, details: { previousStatus: currentStatus, status: SellerApplicationStatus.CANCELLED_BY_APPLICANT, cancelledNotificationCount, applicantProfileCleared: true, verifiedContactCleared: true, documentReferencesCleared: true }, at: now },
            domainEventOutbox: this.createLifecycleDomainEventOutboxItem(
              app.id, 'CANCELLED_BY_APPLICANT', userId, currentStatus,
              SellerApplicationStatus.CANCELLED_BY_APPLICANT, now,
            ),
            ...(cleanupItems.length ? { documentCleanupOutbox: { $each: cleanupItems } } : {}),
          },
        },
        { returnDocument: 'after' },
      );

      if (!cancelled) {
        throw new ConflictException('The application state changed while cancellation was being recorded. Please refresh and retry.');
      }

      return {
        applicationId,
        status: cancelled.status,
        cancelledAt: now,
        documentCleanupPending: cleanupItems.length > 0 || hasPendingCleanup,
      };
    } finally {
      if (activationLockAcquired) {
        await this.redis.eval(
          "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
          1,
          activationLockKey,
          activationLockToken,
        );
      }
      await mutationLease.release();
    }
  }

  async updateDraft(userId: string, applicationId: string, dto: SaveSellerApplicationDto) {
    await this.getApplicant(userId);
    await this.getOwned(applicationId, userId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      const app = await this.getOwned(applicationId, userId);
      if (app.retentionCleanupQueued) throw new ConflictException('Application retention expiry is already in progress.');
      if (![SellerApplicationStatus.DRAFT, SellerApplicationStatus.CHANGES_REQUESTED, SellerApplicationStatus.CONTACT_VERIFICATION_PENDING].includes(app.status)) {
        throw new ConflictException('Application cannot be edited in its current state.');
      }
      let businessTypeChange: { from: string; to: string } | undefined;
      if (dto.profile) {
        const incomingProfile = dto.profile as Record<string, unknown>;
        const previousType = app.profile?.businessType;
        const nextType = incomingProfile?.businessType;
        if (previousType && nextType && previousType !== nextType) {
          if (![SellerApplicationStatus.DRAFT, SellerApplicationStatus.CONTACT_VERIFICATION_PENDING].includes(app.status)) {
            throw new ConflictException('Business type can only be changed while the application is in preview.');
          }
          businessTypeChange = { from: String(previousType), to: String(nextType) };
        }
        const mergedProfile = this.validateDraftProfile(
          mergeSellerApplicationDraftProfile((app.profile ?? {}) as Record<string, unknown>, dto.profile),
        );
        const aggregate = this.toDomain(app);
        aggregate.replaceProfile(mergedProfile as Record<string, unknown>);
        app.profile = aggregate.getProfile() as Partial<SellerApplicationProfile>;
      }
      app.revision += 1;
      await this.audit(app, 'DRAFT_UPDATED', userId, {
        revision: app.revision,
        ...(businessTypeChange ? { businessTypeChange } : {}),
      });
      lease.assertActive();
      try {
        await app.save();
      } catch (error) {
        if (error instanceof Error && error.name === 'VersionError') {
          throw new ConflictException('Application was updated by another operation. Reload and retry.');
        }
        throw error;
      }
      return this.publicView(app);
    });
  }

  async myApplications(userId: string) {
    await this.getApplicant(userId);
    const apps = await this.model.find({ applicantUserId: userId }).sort({ createdAt: -1 }).limit(50);
    return apps.map(app => this.publicView(app));
  }

  /**
   * Builds a cross-collection applicant search filter. Search is deliberately
   * limited to identity fields and never changes the response allowlist.
   */
  private async buildApplicantSearchFilter(search?: string): Promise<Record<string, unknown> | null> {
    const term = typeof search === 'string' ? search.trim().slice(0, 100) : '';
    if (!term) return null;

    const escaped = term.split('').map((character) => '.*+?^${}()|[]\\'.includes(character) ? '\\' + character : character).join('');
    const matcher = new RegExp(escaped, 'i');
    const matchingUserIds = await this.userModel.distinct('_id', {
      $or: [
        { username: matcher },
        { fullName: matcher },
        { phoneNumber: matcher },
        { email: matcher },
      ],
    });

    const applicantIds = matchingUserIds.map((id) => id.toString());
    const alternatives: Record<string, unknown>[] = [
      { 'profile.nationalId': matcher },
      { 'profile.representativeNationalId': matcher },
      { 'profile.legalName': matcher },
      { 'profile.storefrontName': matcher },
      { 'profile.registrationNumber': matcher },
    ];
    if (applicantIds.length > 0) {
      alternatives.push({ applicantUserId: { $in: applicantIds } });
    }

    return { $or: alternatives };
  }

  /**
   * Minimal operational tracking view for support staff, bots and low-level admins.
   * This endpoint intentionally never returns drafts or private application payloads.
   */
  async operationalTrackingList(actorId: string, status?: SellerApplicationStatus, page = 1, limit = 25, search?: string) {
    const actor = await this.users.findById(UserId.createFromPlain(actorId));
    if (!actor) {
      throw new ForbiddenException('Insufficient permissions.');
    }

    const role = actor.getRole().getValue();
    const isAllowedRole =
      role === UserRole.SUPPORT ||
      role === UserRole.BOT ||
      (role === UserRole.ADMIN &&
        [AdminLevel.TRAINEE, AdminLevel.STANDARD].includes(actor.getAdminLevel() as AdminLevel));

    if (!isAllowedRole) {
      throw new ForbiddenException('This operational tracking endpoint is not available for this account.');
    }

    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const safePage = Math.max(page, 1);
    const query: Record<string, unknown> = {
      status: status
        ? status === SellerApplicationStatus.DRAFT
          ? { $in: [] }
          : status
        : { $ne: SellerApplicationStatus.DRAFT },
    };

    const searchFilter = await this.buildApplicantSearchFilter(search);
    if (searchFilter) Object.assign(query, searchFilter);

    const [applications, total] = await Promise.all([
      this.model
        .find(query)
        .select({ applicantUserId: 1, profile: 1, status: 1, submittedAt: 1, createdAt: 1 })
        .sort({ submittedAt: -1, createdAt: -1 })
        .skip((safePage - 1) * safeLimit)
        .limit(safeLimit),
      this.model.countDocuments(query),
    ]);

    const applicantIds = [...new Set(applications.map((application) => application.applicantUserId))];
    const applicantRecords = await this.userModel
      .find({ _id: { $in: applicantIds } })
      .select({ _id: 1, fullName: 1, phoneNumber: 1 })
      .lean();
    const applicantsById = new Map(
      applicantRecords.map((applicant) => [String(applicant._id), applicant]),
    );

    await Promise.all(applications.map(application => this.recordSensitiveAccess(application, actorId, SellerDocumentAccessOperation.OPERATIONAL_APPLICATION_LIST)));
    const items = applications.map((application) => {
      const applicant = applicantsById.get(application.applicantUserId);
      const profile = application.profile ?? {};
      const legalName = typeof profile.legalName === 'string' ? profile.legalName : null;
      const nationalId = typeof profile.nationalId === 'string' ? profile.nationalId : typeof profile.representativeNationalId === 'string' ? profile.representativeNationalId : null;

      return {
        applicationId: application.id,
        applicantName: legalName || applicant?.fullName || null,
        nationalId,
        phoneNumber: applicant?.phoneNumber ?? null,
        status: application.status,
        submittedAt: application.submittedAt ?? null,
        createdAt: application.createdAt,
      };
    });

    return {
      items,
      total,
      page: safePage,
      limit: safeLimit,
      pages: Math.ceil(total / safeLimit),
    };
  }

  async adminList(actorId: string, status?: SellerApplicationStatus, page = 1, limit = 25, search?: string) {
    const reviewer = await this.assertReviewer(actorId);
    const isDeveloper = reviewer.getRole().getValue() === UserRole.DEVELOPER;
    const query: any = {};
    if (status) query.status = status;
    if (!isDeveloper) {
      if (status === SellerApplicationStatus.DRAFT) {
        return { items: [], total: 0, page, limit: Math.min(limit, 100), pages: 0 };
      }
      if (status) {
        query.status = status;
      } else {
        query.status = { $ne: SellerApplicationStatus.DRAFT };
      }
    }
    const searchFilter = await this.buildApplicantSearchFilter(search);
    if (searchFilter) Object.assign(query, searchFilter);

    const [items, total] = await Promise.all([
      this.model.find(query).sort({ submittedAt: 1, createdAt: 1 }).skip((page - 1) * limit).limit(Math.min(limit, 100)),
      this.model.countDocuments(query),
    ]);
    const safeLimit = Math.min(limit, 100);

    await Promise.all(items.map(app => this.recordSensitiveAccess(app, actorId, SellerDocumentAccessOperation.ADMIN_APPLICATION_LIST)));
    return {
      items: items.map((app) => this.publicView(app)),
      total,
      page,
      limit: safeLimit,
      pages: Math.ceil(total / safeLimit),
    };
  }

  private async assertReviewer(actorId: string) {
    const actor = await this.users.findById(UserId.createFromPlain(actorId));
    if (!actor) throw new ForbiddenException();
    if (!(await this.hasActivePccGovernance(actorId))) {
      throw new ForbiddenException('Reviewer account must have a registered, ACTIVE PCC account-control profile.');
    }
    const role = actor.getRole().getValue();
    const isDeveloper = role === UserRole.DEVELOPER;
    const adminLevel = actor.getAdminLevel();
    const isPrivilegedAdmin =
      role === UserRole.ADMIN &&
      [AdminLevel.HIGH_ACCESS, AdminLevel.OWNER].includes(adminLevel as AdminLevel);

    if (!isDeveloper && !isPrivilegedAdmin) {
      throw new ForbiddenException('Full seller application review access requires ADMIN HIGH_ACCESS/OWNER or DEVELOPER.');
    }
    return actor;
  }

  private async assertReviewOwnership(actorId: string, app: SellerApplicationDocument): Promise<void> {
    if (app.status === SellerApplicationStatus.PENDING_REVIEW) {
      throw new ConflictException('Assign or claim this application before reviewing documents or making a decision.');
    }
    if (app.status === SellerApplicationStatus.IN_REVIEW && !app.reviewOwnerId) {
      throw new ConflictException('This application has no assigned reviewer. Assign or claim it again before continuing.');
    }
    if (app.status !== SellerApplicationStatus.IN_REVIEW || app.reviewOwnerId === actorId) return;
    const actor = await this.assertReviewer(actorId);
    if (actor.getRole().getValue() !== UserRole.DEVELOPER) {
      throw new ForbiddenException('Only the assigned reviewer or a DEVELOPER may make decisions on this application.');
    }
  }

  async adminDetail(actorId: string, applicationId: string) {
    const app = await this.model.findById(applicationId);
    if (!app) throw new NotFoundException('Seller application not found.');
    const reviewer = await this.assertReviewer(actorId).catch(async (error: unknown) => {
      await this.recordSensitiveAccess(app, actorId, SellerDocumentAccessOperation.ADMIN_APPLICATION_DETAIL, null, SellerDocumentAccessOutcome.DENIED);
      throw error;
    });
    if (app.status === SellerApplicationStatus.DRAFT && reviewer.getRole().getValue() !== UserRole.DEVELOPER) {
      await this.recordSensitiveAccess(app, actorId, SellerDocumentAccessOperation.ADMIN_APPLICATION_DETAIL, null, SellerDocumentAccessOutcome.DENIED);
      throw new NotFoundException('Seller application not found.');
    }
    await this.recordSensitiveAccess(app, actorId, SellerDocumentAccessOperation.ADMIN_APPLICATION_DETAIL);
    const sensitiveAccessAudit = await this.accessAuditModel.find({ applicationId: app.id }).sort({ occurredAt: -1 }).limit(100).lean();
    return { ...this.publicView(app), audit: (app.audit ?? []).map((event: any) => ({ ...(typeof event.toObject === 'function' ? event.toObject() : event), details: this.sanitizeAuditDetails(event.details ?? {}) })), sensitiveAccessAudit };
  }

  async assignReview(actorId: string, applicationId: string, reviewerId = actorId) {
    await this.assertReviewer(actorId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      if (!isValidObjectId(reviewerId)) throw new BadRequestException('reviewerId must be a valid MongoDB id.');
      const targetReviewer = await this.assertReviewer(reviewerId);
      const targetRole = targetReviewer.getRole().getValue();
      if (![UserRole.ADMIN, UserRole.DEVELOPER].includes(targetRole)) {
        throw new ForbiddenException('The assigned reviewer must be an authorized ADMIN or DEVELOPER.');
      }

      const app = await this.model.findById(applicationId);
      if (!app) throw new NotFoundException('Seller application not found.');
      if (![SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW].includes(app.status)) {
        throw new ConflictException('Only applications waiting for review can be assigned.');
      }
      if (app.status === SellerApplicationStatus.IN_REVIEW && app.reviewOwnerId && app.reviewOwnerId !== actorId) {
        // Reassignment is deliberately restricted to DEVELOPER to prevent a
        // reviewer from silently taking work already owned by another reviewer.
        const actor = await this.users.findById(UserId.createFromPlain(actorId));
        if (actor?.getRole().getValue() !== UserRole.DEVELOPER) {
          throw new ConflictException('This application is already assigned. Only a DEVELOPER may reassign it.');
        }
      }

      const now = new Date();
      const previousReviewerId = app.reviewOwnerId ?? null;
      const assignmentAction = previousReviewerId && previousReviewerId !== reviewerId ? 'REVIEW_REASSIGNED' : 'REVIEW_ASSIGNED';
      await this.audit(app, assignmentAction, actorId, { previousReviewerId, reviewerId });
      lease.assertActive();
      const updated = await this.model.findOneAndUpdate(
        {
          _id: applicationId,
          status: app.status,
          __v: app.__v,
          ...(app.status === SellerApplicationStatus.IN_REVIEW && previousReviewerId ? { reviewOwnerId: previousReviewerId } : {}),
        },
        {
          $inc: { __v: 1 },
          $set: {
            status: SellerApplicationStatus.IN_REVIEW,
            reviewOwnerId: reviewerId,
            reviewAssignedAt: now,
            reviewStartedAt: app.reviewStartedAt ?? now,
            statusChangedAt: now,
            lastActivityAt: now,
          },
          $push: {
            audit: {
              action: previousReviewerId && previousReviewerId !== reviewerId ? 'REVIEW_REASSIGNED' : 'REVIEW_ASSIGNED',
              // actorId is the human/system actor who performed the assignment.
              // reviewerId is the workload owner and is deliberately stored separately.
              actorId,
              details: { assignedBy: actorId, previousReviewerId, reviewerId, assignedReviewerId: reviewerId, status: SellerApplicationStatus.IN_REVIEW },
              at: now,
            },
            domainEventOutbox: this.createLifecycleDomainEventOutboxItem(
              String(app._id), assignmentAction, actorId, app.status, SellerApplicationStatus.IN_REVIEW, now,
              { previousReviewerId, reviewerId },
            ),
          },
        },
        { returnDocument: 'after' },
      );
      if (!updated) throw new ConflictException('Application assignment changed concurrently. Refresh the queue and retry.');
      return { ...this.publicView(updated), audit: (updated.audit ?? []).map((event: any) => ({ ...(typeof event.toObject === 'function' ? event.toObject() : event), details: this.sanitizeAuditDetails(event.details ?? {}) })) };
    });
  }

  async eligibleReviewers(actorId: string) {
    await this.assertReviewer(actorId);
    const candidates = await this.userModel.find({
      $or: [
        { role: UserRole.DEVELOPER },
        { role: UserRole.ADMIN, adminLevel: { $in: [AdminLevel.HIGH_ACCESS, AdminLevel.OWNER] } },
      ],
    }).select({ fullName: 1, username: 1, role: 1, adminLevel: 1 }).sort({ fullName: 1 }).lean();

    // Candidate identity/role comes from User; current account-control eligibility comes only from PCC.
    const reviewers = [];
    for (const candidate of candidates) {
      if (await this.hasActivePccGovernance(String(candidate._id))) reviewers.push(candidate);
    }
    return reviewers.map((reviewer: any) => ({
      reviewerId: String(reviewer._id),
      fullName: reviewer.fullName,
      username: reviewer.username ?? null,
      role: reviewer.role,
      adminLevel: reviewer.adminLevel ?? null,
    }));
  }

  async reviewQueue(actorId: string, filters: {
    status?: SellerApplicationStatus;
    reviewerId?: string;
    unassigned?: boolean;
    overdue?: boolean;
    businessType?: SellerBusinessType;
    from?: string;
    to?: string;
    q?: string;
    page?: number;
    limit?: number;
  } = {}) {
    await this.assertReviewer(actorId);
    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters.limit) || 25));
    const allowedStatuses = [SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW];
    if (filters.status && !allowedStatuses.includes(filters.status)) {
      throw new BadRequestException('Review queue supports only PENDING_REVIEW and IN_REVIEW statuses.');
    }
    const query: Record<string, any> = { status: filters.status ?? { $in: allowedStatuses } };
    if (filters.reviewerId) {
      if (!isValidObjectId(filters.reviewerId)) throw new BadRequestException('reviewerId must be a valid MongoDB id.');
      query.reviewOwnerId = filters.reviewerId;
    } else if (filters.unassigned) {
      query.$or = [{ reviewOwnerId: null }, { reviewOwnerId: { $exists: false } }];
    }
    if (filters.businessType) {
      if (!Object.values(SellerBusinessType).includes(filters.businessType)) throw new BadRequestException('Invalid businessType filter.');
      query.businessType = filters.businessType;
    }
    const from = filters.from ? new Date(filters.from) : null;
    const to = filters.to ? new Date(filters.to) : null;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime())) || (from && to && from > to)) {
      throw new BadRequestException('Invalid submitted date range.');
    }
    if (from || to) query.submittedAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    if (filters.overdue) {
      const now = Date.now();
      query.$and = [
        { $or: [
          { status: SellerApplicationStatus.PENDING_REVIEW, lastActivityAt: { $lte: new Date(now - 24 * 60 * 60 * 1000) } },
          { status: SellerApplicationStatus.IN_REVIEW, lastActivityAt: { $lte: new Date(now - 48 * 60 * 60 * 1000) } },
        ] },
      ];
    }
    const searchFilter = await this.buildApplicantSearchFilter(filters.q);
    if (searchFilter) query.$and = [...(query.$and ?? []), searchFilter];
    const [apps, total] = await Promise.all([
      this.model.find(query).select({ applicantUserId: 1, status: 1, businessType: 1, profile: 1, submittedAt: 1, statusChangedAt: 1, lastActivityAt: 1, reviewOwnerId: 1, reviewAssignedAt: 1, reviewStartedAt: 1, createdAt: 1, updatedAt: 1 }).sort({ statusChangedAt: 1, submittedAt: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      this.model.countDocuments(query),
    ]);
    if (apps.length) {
      await this.accessAuditModel.insertMany(apps.map((app: any) => ({ applicationId: String(app._id), actorId, operation: SellerDocumentAccessOperation.ADMIN_APPLICATION_LIST, outcome: SellerDocumentAccessOutcome.SUCCESS, occurredAt: new Date() })));
    }
    const now = Date.now();
    return {
      items: apps.map((app: any) => ({
        applicationId: String(app._id),
        status: app.status,
        businessType: app.businessType ?? app.profile?.businessType ?? null,
        applicantName: app.profile?.legalName ?? app.profile?.storefrontName ?? null,
        submittedAt: app.submittedAt ?? null,
        statusChangedAt: app.statusChangedAt ?? app.updatedAt ?? app.createdAt,
        lastActivityAt: app.lastActivityAt ?? app.updatedAt ?? app.createdAt,
        reviewerId: app.reviewOwnerId ?? null,
        assignedAt: app.reviewAssignedAt ?? null,
        stageAgeHours: Math.max(0, Math.round((now - new Date(app.statusChangedAt ?? app.updatedAt ?? app.createdAt).getTime()) / 360000) / 10),
        inactiveHours: Math.max(0, Math.round((now - new Date(app.lastActivityAt ?? app.updatedAt ?? app.createdAt).getTime()) / 360000) / 10),
        overdue: app.status === SellerApplicationStatus.PENDING_REVIEW
          ? now - new Date(app.lastActivityAt ?? app.updatedAt ?? app.createdAt).getTime() >= 24 * 3600000
          : now - new Date(app.lastActivityAt ?? app.updatedAt ?? app.createdAt).getTime() >= 48 * 3600000,
      })),
      total, page, limit, pages: Math.ceil(total / limit),
    };
  }

  async reviewerPerformance(actorId: string, from?: string, to?: string) {
    await this.assertReviewer(actorId);
    const now = new Date();
    const retentionCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const start = from ? new Date(from) : retentionCutoff;
    const end = to ? new Date(to) : now;
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end || start < retentionCutoff || end > now) {
      throw new BadRequestException('Reviewer performance reports are complete only for date ranges within the last 30 days.');
    }
    const rows = await this.model.aggregate([
      { $match: { audit: { $elemMatch: { at: { $gte: start, $lte: end } } } } },
      { $unwind: '$audit' },
      { $match: { 'audit.at': { $gte: start, $lte: end }, 'audit.actorId': { $type: 'string' }, 'audit.action': { $in: ['REVIEW_ASSIGNED', 'REVIEW_REASSIGNED', 'REVIEW_STARTED', 'CHANGES_REQUESTED', 'APPROVED_ACTIVATION_PENDING', 'REJECTED', 'DOCUMENT_REVIEWED'] } } },
      // Assignment workload belongs to the reviewer receiving the work;
      // decisions and document reviews belong to the actor performing them.
      // Legacy assignment events stored the target reviewer in actorId, so
      // details.reviewerId is the compatible fallback for those records.
      { $addFields: {
        performanceReviewerId: {
          $cond: [
            { $in: ['$audit.action', ['REVIEW_ASSIGNED', 'REVIEW_REASSIGNED']] },
            { $ifNull: ['$audit.details.assignedReviewerId', { $ifNull: ['$audit.details.reviewerId', '$audit.actorId'] }] },
            '$audit.actorId',
          ],
        },
      } },
      { $group: {
        _id: { applicationId: '$_id', reviewerId: '$performanceReviewerId' },
        assignedAt: { $max: { $cond: [{ $in: ['$audit.action', ['REVIEW_ASSIGNED', 'REVIEW_REASSIGNED', 'REVIEW_STARTED']] }, '$audit.at', null] } },
        decisionAt: { $max: { $cond: [{ $in: ['$audit.action', ['CHANGES_REQUESTED', 'APPROVED_ACTIVATION_PENDING', 'REJECTED']] }, '$audit.at', null] } },
        assignedCount: { $sum: { $cond: [{ $in: ['$audit.action', ['REVIEW_ASSIGNED', 'REVIEW_REASSIGNED', 'REVIEW_STARTED']] }, 1, 0] } },
        decisionCount: { $sum: { $cond: [{ $in: ['$audit.action', ['CHANGES_REQUESTED', 'APPROVED_ACTIVATION_PENDING', 'REJECTED']] }, 1, 0] } },
        documentsReviewed: { $sum: { $cond: [{ $eq: ['$audit.action', 'DOCUMENT_REVIEWED'] }, 1, 0] } },
        approved: { $sum: { $cond: [{ $eq: ['$audit.action', 'APPROVED_ACTIVATION_PENDING'] }, 1, 0] } },
        rejected: { $sum: { $cond: [{ $eq: ['$audit.action', 'REJECTED'] }, 1, 0] } },
        changesRequested: { $sum: { $cond: [{ $eq: ['$audit.action', 'CHANGES_REQUESTED'] }, 1, 0] } },
      } },
      { $match: { '_id.reviewerId': { $type: 'string', $ne: '' } } },
      { $group: {
        _id: '$_id.reviewerId',
        assigned: { $sum: '$assignedCount' },
        reviewed: { $sum: '$decisionCount' },
        documentsReviewed: { $sum: '$documentsReviewed' },
        approved: { $sum: '$approved' },
        rejected: { $sum: '$rejected' },
        changesRequested: { $sum: '$changesRequested' },
        totalReviewMs: { $sum: { $cond: [{ $and: [{ $ne: ['$assignedAt', null] }, { $ne: ['$decisionAt', null] }, { $gte: ['$decisionAt', '$assignedAt'] }] }, { $subtract: ['$decisionAt', '$assignedAt'] }, 0] } },
        timedReviews: { $sum: { $cond: [{ $and: [{ $ne: ['$assignedAt', null] }, { $ne: ['$decisionAt', null] }, { $gte: ['$decisionAt', '$assignedAt'] }] }, 1, 0] } },
      } },
      { $sort: { reviewed: -1, assigned: -1, _id: 1 } },
    ]);
    const reviewerIds = rows.map((row: any) => row._id);
    const reviewerUsers = await this.userModel.find({ _id: { $in: reviewerIds } }).select({ fullName: 1, username: 1, role: 1, adminLevel: 1 }).lean();
    const reviewerById = new Map<string, any>(reviewerUsers.map((reviewer: any): [string, any] => [String(reviewer._id), reviewer]));
    return {
      from: start, to: end, coverageWindowDays: 30,
      items: rows.map((row: any) => ({
        reviewerId: row._id,
        reviewer: reviewerById.has(row._id) ? { fullName: (reviewerById.get(row._id) as any).fullName, username: (reviewerById.get(row._id) as any).username ?? null, role: (reviewerById.get(row._id) as any).role, adminLevel: (reviewerById.get(row._id) as any).adminLevel ?? null } : null,
        assigned: row.assigned,
        reviewed: row.reviewed,
        documentsReviewed: row.documentsReviewed,
        approved: row.approved,
        rejected: row.rejected,
        changesRequested: row.changesRequested,
        averageReviewHours: row.timedReviews ? Math.round((row.totalReviewMs / row.timedReviews / 3600000) * 100) / 100 : null,
      })),
    };
  }

  async reviewAlerts(actorId: string, pendingHours = 24, inReviewHours = 48, changesRequestedHours = 72, limit = 100) {
    await this.assertReviewer(actorId);
    const thresholds = [pendingHours, inReviewHours, changesRequestedHours];
    if (thresholds.some(value => !Number.isFinite(value) || value < 1 || value > 720)) {
      throw new BadRequestException('Alert thresholds must be between 1 and 720 hours.');
    }
    const now = Date.now();
    const staleJobLockBefore = new Date(now - 2 * 60 * 1000);
    const staleManualReplayLockBefore = new Date(now - 10 * 60 * 1000);
    const query = {
      $or: [
        { status: SellerApplicationStatus.PENDING_REVIEW, lastActivityAt: { $lte: new Date(now - pendingHours * 3600000) } },
        { status: SellerApplicationStatus.IN_REVIEW, lastActivityAt: { $lte: new Date(now - inReviewHours * 3600000) } },
        { status: SellerApplicationStatus.CHANGES_REQUESTED, lastActivityAt: { $lte: new Date(now - changesRequestedHours * 3600000) } },
      ],
    };
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const [
      apps, total,
      failedNotificationApps, failedNotificationCounts,
      failedCleanupApps, failedCleanupCounts,
      failedDomainEventApps, failedDomainEventCounts,
    ] = await Promise.all([
      this.model.find(query).select({ status: 1, lastActivityAt: 1, statusChangedAt: 1, submittedAt: 1, reviewOwnerId: 1, businessType: 1, profile: 1, createdAt: 1, updatedAt: 1 }).sort({ lastActivityAt: 1, statusChangedAt: 1 }).limit(safeLimit).lean(),
      this.model.countDocuments(query),
      this.model.find({ notificationOutbox: { $elemMatch: { $or: [{ status: 'FAILED' }, { status: 'PROCESSING', lockedAt: { $lte: staleJobLockBefore } }] } } }).select({ notificationOutbox: 1 }).limit(50).lean(),
      this.model.aggregate([{ $match: { notificationOutbox: { $elemMatch: { $or: [{ status: 'FAILED' }, { status: 'PROCESSING', lockedAt: { $lte: staleJobLockBefore } }] } } } }, { $unwind: '$notificationOutbox' }, { $match: { $or: [{ 'notificationOutbox.status': 'FAILED' }, { 'notificationOutbox.status': 'PROCESSING', 'notificationOutbox.lockedAt': { $lte: staleJobLockBefore } }] } }, { $count: 'count' }]),
      this.model.find({ documentCleanupOutbox: { $elemMatch: { $or: [{ status: 'FAILED' }, { status: 'PROCESSING', lockedAt: { $lte: staleJobLockBefore } }] } } }).select({ documentCleanupOutbox: 1 }).limit(50).lean(),
      this.model.aggregate([{ $match: { documentCleanupOutbox: { $elemMatch: { $or: [{ status: 'FAILED' }, { status: 'PROCESSING', lockedAt: { $lte: staleJobLockBefore } }] } } } }, { $unwind: '$documentCleanupOutbox' }, { $match: { $or: [{ 'documentCleanupOutbox.status': 'FAILED' }, { 'documentCleanupOutbox.status': 'PROCESSING', 'documentCleanupOutbox.lockedAt': { $lte: staleJobLockBefore } }] } }, { $count: 'count' }]),
      this.model.find({ domainEventOutbox: { $elemMatch: { $or: [{ status: 'FAILED' }, { status: 'PROCESSING', claimKind: { $ne: 'MANUAL_REPLAY' }, lockedAt: { $lte: staleJobLockBefore } }, { status: 'PROCESSING', claimKind: 'MANUAL_REPLAY', lockedAt: { $lte: staleManualReplayLockBefore } }, { status: 'PROCESSING', lockedAt: null }, { status: 'PROCESSING', lockedAt: { $exists: false } }] } } }).select({ domainEventOutbox: 1 }).limit(50).lean(),
      this.model.aggregate([{ $match: { domainEventOutbox: { $elemMatch: { $or: [{ status: 'FAILED' }, { status: 'PROCESSING', claimKind: { $ne: 'MANUAL_REPLAY' }, lockedAt: { $lte: staleJobLockBefore } }, { status: 'PROCESSING', claimKind: 'MANUAL_REPLAY', lockedAt: { $lte: staleManualReplayLockBefore } }, { status: 'PROCESSING', lockedAt: null }, { status: 'PROCESSING', lockedAt: { $exists: false } }] } } } }, { $unwind: '$domainEventOutbox' }, { $match: { $or: [{ 'domainEventOutbox.status': 'FAILED' }, { 'domainEventOutbox.status': 'PROCESSING', 'domainEventOutbox.claimKind': { $ne: 'MANUAL_REPLAY' }, 'domainEventOutbox.lockedAt': { $lte: staleJobLockBefore } }, { 'domainEventOutbox.status': 'PROCESSING', 'domainEventOutbox.claimKind': 'MANUAL_REPLAY', 'domainEventOutbox.lockedAt': { $lte: staleManualReplayLockBefore } }, { 'domainEventOutbox.status': 'PROCESSING', 'domainEventOutbox.lockedAt': null }, { 'domainEventOutbox.status': 'PROCESSING', 'domainEventOutbox.lockedAt': { $exists: false } }] } }, { $count: 'count' }]),
    ]);
    if (apps.length) {
      await this.accessAuditModel.insertMany(apps.map((app: any) => ({
        applicationId: String(app._id),
        actorId,
        operation: SellerDocumentAccessOperation.ADMIN_APPLICATION_LIST,
        outcome: SellerDocumentAccessOutcome.SUCCESS,
        occurredAt: new Date(),
      })));
    }
    const failedJobs = [
      ...failedNotificationApps.flatMap((app: any) => (app.notificationOutbox ?? []).filter((job: any) => job.status === 'FAILED' || (job.status === 'PROCESSING' && job.lockedAt && job.lockedAt <= staleJobLockBefore)).map((job: any) => ({
        applicationId: String(app._id), jobType: 'NOTIFICATION', eventType: job.type, status: job.status,
        jobId: job.eventId, attempts: job.attempts, nextAttemptAt: job.nextAttemptAt, lockedAt: job.lockedAt ?? null,
        lastError: job.lastError ? sanitizeDecisionReason(String(job.lastError)).slice(0, 500) : null,
      }))),
      ...failedCleanupApps.flatMap((app: any) => (app.documentCleanupOutbox ?? []).filter((job: any) => job.status === 'FAILED' || (job.status === 'PROCESSING' && job.lockedAt && job.lockedAt <= staleJobLockBefore)).map((job: any) => ({
        applicationId: String(app._id), jobType: 'DOCUMENT_CLEANUP', status: job.status,
        jobId: job.cleanupId, attempts: job.attempts, nextAttemptAt: job.nextAttemptAt, lockedAt: job.lockedAt ?? null,
        lastError: job.lastError ? sanitizeDecisionReason(String(job.lastError)).slice(0, 500) : null,
      }))),
      ...failedDomainEventApps.flatMap((app: any) => (app.domainEventOutbox ?? []).filter((job: any) => job.status === 'FAILED' || (job.status === 'PROCESSING' && (!job.lockedAt || (job.claimKind === 'MANUAL_REPLAY' ? job.lockedAt <= staleManualReplayLockBefore : job.lockedAt <= staleJobLockBefore)))).map((job: any) => ({
        applicationId: String(app._id), jobType: 'DOMAIN_EVENT', eventType: job.eventName, status: job.status,
        jobId: job.eventId, attempts: job.attempts, nextAttemptAt: job.nextAttemptAt, lockedAt: job.lockedAt ?? null,
        replayCount: job.replayCount ?? 0, lastReplayAt: job.lastReplayAt ?? null, lastReplayBy: job.lastReplayBy ?? null,
        lastError: ['PUBLISH_FAILED', 'UNSUPPORTED_DOMAIN_EVENT', 'UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION'].includes(String(job.lastError))
          ? job.lastError : (job.lastError ? 'PUBLISH_FAILED' : null),
        attemptHistory: (job.attemptHistory ?? []).slice(-20).map((entry: any) => ({
          attempt: entry.attempt, kind: entry.kind, actorId: entry.actorId ?? null, outcome: entry.outcome,
          errorCode: ['PUBLISH_FAILED', 'UNSUPPORTED_DOMAIN_EVENT', 'UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION', 'LEASE_EXPIRED_RECOVERED', 'MANUAL_REPLAY_LEASE_EXPIRED'].includes(String(entry.errorCode)) ? entry.errorCode : (entry.errorCode ? 'PUBLISH_FAILED' : null), at: entry.at,
        })),
      }))),
    ];
    return {
      thresholds: { pendingReviewHours: pendingHours, inReviewHours, changesRequestedHours },
      deliveryFailures: {
        notificationJobs: failedNotificationCounts[0]?.count ?? 0,
        documentCleanupJobs: failedCleanupCounts[0]?.count ?? 0,
        domainEventJobs: failedDomainEventCounts[0]?.count ?? 0,
        itemsTruncated: (failedNotificationCounts[0]?.count ?? 0) + (failedCleanupCounts[0]?.count ?? 0) + (failedDomainEventCounts[0]?.count ?? 0) > Math.min(100, failedJobs.length),
        items: failedJobs.slice(0, 100),
      },
      total,
      truncated: total > apps.length,
      items: apps.map((app: any) => ({
        applicationId: String(app._id),
        status: app.status,
        reviewerId: app.reviewOwnerId ?? null,
        businessType: app.businessType ?? app.profile?.businessType ?? null,
        statusChangedAt: app.statusChangedAt ?? app.submittedAt ?? app.createdAt,
        inactiveHours: Math.max(0, Math.round((now - new Date(app.lastActivityAt ?? app.statusChangedAt ?? app.submittedAt ?? app.createdAt).getTime()) / 360000) / 10),
        stageAgeHours: Math.max(0, Math.round((now - new Date(app.statusChangedAt ?? app.submittedAt ?? app.createdAt).getTime()) / 360000) / 10),
      })),
    };
  }

  async adminHistory(actorId: string, applicationId: string, limit = 200, offset = 0) {
    const app = await this.model.findById(applicationId);
    if (!app) throw new NotFoundException('Seller application not found.');
    const reviewer = await this.assertReviewer(actorId);
    if (app.status === SellerApplicationStatus.DRAFT && reviewer.getRole().getValue() !== UserRole.DEVELOPER) {
      throw new NotFoundException('Seller application not found.');
    }
    await this.recordSensitiveAccess(app, actorId, SellerDocumentAccessOperation.ADMIN_APPLICATION_DETAIL);
    const safeLimit = Math.min(500, Math.max(1, Number(limit) || 200));
    const safeOffset = Math.min(10_000, Math.max(0, Math.trunc(Number(offset) || 0)));
    const [accessHistory, accessHistoryTotal, lifecycleAudit] = await Promise.all([
      this.accessAuditModel.find({ applicationId: app.id }).sort({ occurredAt: -1 }).skip(safeOffset).limit(safeLimit).lean(),
      this.accessAuditModel.countDocuments({ applicationId: app.id }),
      this.lifecycleAudit.listByApplication(app.id, safeLimit, safeOffset),
    ]);
    const auditEvents = app.audit ?? [];
    return {
      applicationId: app.id,
      totalEvents: auditEvents.length,
      eventsTruncated: safeOffset + safeLimit < auditEvents.length,
      nextOffset: safeOffset + safeLimit < auditEvents.length || safeOffset + safeLimit < accessHistoryTotal || safeOffset + safeLimit < lifecycleAudit.total ? safeOffset + safeLimit : null,
      events: auditEvents.slice(Math.max(0, auditEvents.length - safeOffset - safeLimit), Math.max(0, auditEvents.length - safeOffset)).reverse().map((event: any) => ({
        action: event.action,
        actorId: event.actorId,
        at: event.at,
        details: this.sanitizeAuditDetails(event.details ?? {}),
      })),
      lifecycleAuditTotal: lifecycleAudit.total,
      lifecycleAuditTruncated: safeOffset + lifecycleAudit.events.length < lifecycleAudit.total,
      lifecycleAudit: lifecycleAudit.events,
      sensitiveAccessTotal: accessHistoryTotal,
      sensitiveAccessTruncated: safeOffset + accessHistory.length < accessHistoryTotal,
      sensitiveAccess: accessHistory,
      systemJobs: {
        notifications: (app.notificationOutbox ?? []).map((event: any) => ({
          eventId: event.eventId, type: event.type, status: event.status,
          attempts: event.attempts, createdAt: event.createdAt,
          deliveredChannel: event.deliveredChannel ?? null,
          deliveredAt: event.deliveredAt ?? null, lastError: event.lastError ? sanitizeDecisionReason(String(event.lastError)).slice(0, 500) : null,
        })),
        domainEvents: (app.domainEventOutbox ?? []).map((event: any) => ({
          eventId: event.eventId, eventName: event.eventName, status: event.status,
          attempts: event.attempts, replayCount: event.replayCount ?? 0,
          lastReplayAt: event.lastReplayAt ?? null, createdAt: event.createdAt,
          publishedAt: event.publishedAt ?? null, lastReplayBy: event.lastReplayBy ?? null,
          lastError: ['PUBLISH_FAILED', 'UNSUPPORTED_DOMAIN_EVENT', 'UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION'].includes(String(event.lastError))
            ? event.lastError : (event.lastError ? 'PUBLISH_FAILED' : null),
          attemptHistory: (event.attemptHistory ?? []).slice(-50).map((entry: any) => ({
            attempt: entry.attempt, kind: entry.kind, actorId: entry.actorId ?? null, outcome: entry.outcome,
            errorCode: entry.errorCode ?? null, at: entry.at,
          })),
        })),
        documentCleanup: (app.documentCleanupOutbox ?? []).map((item: any) => ({
          cleanupId: item.cleanupId, status: item.status, attempts: item.attempts,
          createdAt: item.createdAt, deliveredAt: item.deliveredAt ?? null,
          lastError: item.lastError ?? null,
        })),
      },
    };
  }


  async requestChanges(actorId: string, applicationId: string, dto: SellerApplicationDecisionDto) {
    const reviewer = await this.assertReviewer(actorId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      const app = await this.model.findById(applicationId);
      if (!app) {
        throw new NotFoundException('Seller application not found.');
      }
      await this.assertReviewOwnership(actorId, app);

      const actorType =
        reviewer.getRole().getValue() === UserRole.DEVELOPER
          ? SellerApplicationActorType.DEVELOPER
          : SellerApplicationActorType.ADMIN;
      const reason = sanitizeDecisionReason(dto.reason?.trim() || 'Additional information required.');
      const aggregate = this.toDomain(app);
      aggregate.requestChanges(actorId, actorType, reason);
      const domainEvents = this.createDomainEventOutboxItems(aggregate, app.status, actorId);
      aggregate.clearEvents();
      await this.audit(app, 'CHANGES_REQUESTED', actorId, { reason });

      const now = new Date();
      lease.assertActive();
      const updated = await this.model.findOneAndUpdate(
        {
          _id: applicationId,
          status: {
            $in: [SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW],
          },
          __v: app.__v,
        },
        {
          $inc: { __v: 1 },
          $set: {
            status: SellerApplicationStatus.CHANGES_REQUESTED,
            decisionActorId: actorId,
            decisionActorType: actorType,
            decisionReason: reason,
            reviewOwnerId: null,
            reviewAssignedAt: null,
            reviewStartedAt: null,
            lastActivityAt: now,
            statusChangedAt: now,
            reviewCompletedAt: now,
          },
          $push: {
            domainEventOutbox: { $each: domainEvents },
            audit: {
              action: 'CHANGES_REQUESTED',
              actorId,
              details: { reason, status: SellerApplicationStatus.CHANGES_REQUESTED },
              at: now,
            },
          },
        },
        { returnDocument: 'after' },
      );

      if (!updated) {
        throw new ConflictException('Application state changed while the review decision was being recorded.');
      }

      return this.publicView(updated);
    });
  }

  async approve(actorId: string, applicationId: string, dto: SellerApplicationDecisionDto) {
    const reviewer = await this.assertReviewer(actorId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      const app = await this.model.findById(applicationId);
      if (!app) {
        throw new NotFoundException('Seller application not found.');
      }
      await this.assertReviewOwnership(actorId, app);

      const activationExpiry = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000);
      const actorType =
        reviewer.getRole().getValue() === UserRole.DEVELOPER
          ? SellerApplicationActorType.DEVELOPER
          : SellerApplicationActorType.ADMIN;
      const reason = dto.reason?.trim() ? sanitizeDecisionReason(dto.reason.trim()) : null;
      let requiredKinds: SellerDocumentKind[];
      try { requiredKinds = requiredSellerDocuments(app.profile); }
      catch { throw new ConflictException('Application profile is no longer valid for approval.'); }
      const notApproved = requiredKinds.filter(kind => !app.documentRefs.some((doc: any) => (doc.documentKind === kind || (doc.documentKind === SellerDocumentKind.OTHER && doc.mappedDocumentKind === kind)) && doc.reviewStatus === SellerDocumentReviewStatus.APPROVED));
      const unapprovedDocumentIds = app.documentRefs.filter((doc: any) => doc.reviewStatus !== SellerDocumentReviewStatus.APPROVED).map((doc: any) => doc.id);
      if (notApproved.length || unapprovedDocumentIds.length) throw new ConflictException({ message: 'Every required document must be present and every uploaded document must be approved before application approval.', missingRequiredKinds: notApproved, unapprovedDocumentIds });
      const aggregate = this.toDomain(app);
      aggregate.approve(actorId, actorType, activationExpiry, reason);
      const domainEvents = this.createDomainEventOutboxItems(aggregate, app.status, actorId);
      aggregate.clearEvents();
      await this.audit(app, 'APPROVED_ACTIVATION_PENDING', actorId, { expiresAt: activationExpiry, reason });

      const now = new Date();
      lease.assertActive();
      const updated = await this.model.findOneAndUpdate(
        {
          _id: applicationId,
          status: {
            $in: [SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW],
          },
          __v: app.__v,
        },
        {
          $inc: { __v: 1 },
          $set: {
            status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
            activationApprovedBy: actorId,
            activationExpiresAt: activationExpiry,
            decisionActorId: actorId,
            decisionActorType: actorType,
            decisionReason: reason,
            decidedAt: now,
            lastActivityAt: now,
            statusChangedAt: now,
            reviewCompletedAt: now,
          },
          $push: {
            domainEventOutbox: { $each: domainEvents },
            audit: {
              action: 'APPROVED_ACTIVATION_PENDING',
              actorId,
              details: { expiresAt: activationExpiry, reason, status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING },
              at: now,
            },
            notificationOutbox: {
              eventId: randomUUID(),
              type: 'APPROVED',
              status: 'PENDING',
              attempts: 0,
              nextAttemptAt: now,
              createdAt: now,
            },
          },
        },
        { returnDocument: 'after' },
      );

      if (!updated) {
        throw new ConflictException('Application state changed while approval was being recorded.');
      }

      return this.publicView(updated);
    });
  }

  async reject(actorId: string, applicationId: string, dto: SellerApplicationDecisionDto) {
    const reviewer = await this.assertReviewer(actorId);
    return this.withApplicationMutationLease(applicationId, async lease => {
      const app = await this.model.findById(applicationId);
      if (!app) {
        throw new NotFoundException('Seller application not found.');
      }
      await this.assertReviewOwnership(actorId, app);

      const actorType =
        reviewer.getRole().getValue() === UserRole.DEVELOPER
          ? SellerApplicationActorType.DEVELOPER
          : SellerApplicationActorType.ADMIN;
      const reason = sanitizeDecisionReason(dto.reason?.trim() || 'Application rejected.');
      const aggregate = this.toDomain(app);
      aggregate.reject(actorId, actorType, reason);
      const domainEvents = this.createDomainEventOutboxItems(aggregate, app.status, actorId);
      aggregate.clearEvents();
      await this.audit(app, 'REJECTED', actorId, { reason, applicantProfileCleared: true, documentReferencesCleared: true });

      const removedDocuments = [...(app.documentRefs ?? [])];
      const now = new Date();
      lease.assertActive();
      const updated = await this.model.findOneAndUpdate(
        {
          _id: applicationId,
          status: {
            $in: [SellerApplicationStatus.PENDING_REVIEW, SellerApplicationStatus.IN_REVIEW, SellerApplicationStatus.CHANGES_REQUESTED],
          },
          __v: app.__v,
        },
        {
          $inc: { __v: 1 },
          $set: {
            status: SellerApplicationStatus.REJECTED,
            decisionActorId: actorId,
            decisionActorType: actorType,
            decisionReason: reason,
            decidedAt: now,
            lastActivityAt: now,
            statusChangedAt: now,
            reviewCompletedAt: now,
            documentRefs: [],
            profile: {},
            verifiedChannel: null,
            verifiedContact: null,
            reviewOwnerId: null,
          },
          $push: {
            domainEventOutbox: { $each: domainEvents },
            audit: { action: 'REJECTED', actorId, details: { reason, status: SellerApplicationStatus.REJECTED, applicantProfileCleared: true, documentReferencesCleared: true }, at: now },
            notificationOutbox: {
              eventId: randomUUID(),
              type: 'REJECTED',
              status: 'PENDING',
              attempts: 0,
              nextAttemptAt: now,
              createdAt: now,
            },
            documentCleanupOutbox: {
              $each: removedDocuments.filter((document) => typeof document.storageKey === 'string' && document.storageKey.length > 0).map((document) => ({
                cleanupId: document.id,
                storageKey: document.storageKey as string,
                status: 'PENDING',
                attempts: 0,
                nextAttemptAt: now,
                createdAt: now,
              })),
            },
          },
        },
        { returnDocument: 'after' },
      );

      if (!updated) {
        throw new ConflictException('Application state changed while rejection was being recorded.');
      }

      const documentCleanupPending = removedDocuments.some(document => typeof document.storageKey === 'string' && document.storageKey.length > 0);

      return {
        ...this.publicView(updated),
        documentCleanupPending,
      };
    });
  }

  async releaseRejectedApplication(actorId: string, applicationId: string) {
    await this.assertReviewer(actorId);
    const app = await this.model.findById(applicationId);
    if (!app) throw new NotFoundException('Seller application not found.');
    if (app.status !== SellerApplicationStatus.REJECTED) {
      throw new ConflictException('Only a rejected application can be released.');
    }
    await this.audit(app, 'REAPPLICATION_RELEASE_REQUESTED', actorId, { notificationQueued: true });
    const now = new Date();
    const eventId = randomUUID();
    const updated = await this.model.findOneAndUpdate(
      {
        _id: app._id,
        status: SellerApplicationStatus.REJECTED,
        __v: app.__v,
        retentionCleanupQueued: { $ne: true },
      },
      {
        $inc: { __v: 1 },
        $set: { retentionCleanupQueued: true },
        $push: {
          notificationOutbox: {
            eventId,
            type: 'REAPPLY_ALLOWED',
            messageReason: 'Your previous rejection reason: ' + sanitizeDecisionReason(
              app.decisionReason || 'Please review the previous application requirements before applying again.',
            ),
            status: 'PENDING',
            attempts: 0,
            nextAttemptAt: now,
            createdAt: now,
          },
          audit: {
            action: 'REAPPLICATION_RELEASE_REQUESTED',
            actorId,
            details: { notificationQueued: true, status: SellerApplicationStatus.REJECTED },
            at: now,
          },
        },
      },
      { returnDocument: 'after' },
    );
    if (!updated) {
      const exists = await this.model.exists({ _id: applicationId });
      if (!exists) throw new NotFoundException('Seller application not found.');
      throw new ConflictException('Only a rejected application can be released, and release can be requested only once.');
    }
    return {
      applicationId,
      status: 'REAPPLICATION_RELEASE_PENDING',
      message: 'The applicant will be notified. The application record will be deleted after successful message delivery and private-document cleanup.',
    };
  }


  async activationStatus(userId: string) {
    let app = await this.model
      .findOne({
        applicantUserId: userId,
        status: {
          $in: [
            SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
            SellerApplicationStatus.ACTIVATION_IN_PROGRESS,
            SellerApplicationStatus.COMPLETED,
          ],
        },
      })
      .sort({ decidedAt: -1 });

    if (!app) {
      return { status: 'NOT_AVAILABLE' };
    }

    if (app.status === SellerApplicationStatus.ACTIVATION_IN_PROGRESS) {
      const currentUser = await this.users.findById(UserId.createFromPlain(userId));

      if (currentUser && await this.isSellerRoleAuthoritative(userId, currentUser.getRole().getValue())) {
        const recoveredAggregate = this.toDomain(app);
        recoveredAggregate.completeActivation();
        const domainEvents = this.createDomainEventOutboxItems(recoveredAggregate, app.status, userId);
        recoveredAggregate.clearEvents();
        await this.audit(app, 'ACTIVATION_RECOVERED', userId, { recoveredFromPersistedSellerRole: true });
        const recoveredAt = new Date();
        const result = await this.model.updateOne(
          {
            _id: app.id,
            status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS,
          },
          {
            $set: {
              status: SellerApplicationStatus.COMPLETED,
              statusChangedAt: recoveredAt,
              activatedAt: recoveredAt,
            },
            $push: {
              domainEventOutbox: { $each: domainEvents },
              audit: {
                action: 'ACTIVATION_RECOVERED',
                actorId: userId,
                details: { recoveredFromPersistedSellerRole: true, status: SellerApplicationStatus.COMPLETED },
                at: recoveredAt,
              },
            },
            $inc: { __v: 1 },
          },
        );

        app = await this.model.findById(app.id);
        if (!app) return { status: 'NOT_AVAILABLE' };
        if (result.modifiedCount > 0 || app.status === SellerApplicationStatus.COMPLETED) {
          return { status: app.status, activatedAt: app.activatedAt };
        }
      } else {
        // Do not recover while another API replica still owns the activation lock.
        const lockExists = await this.redis.exists('seller-activation:lock:' + app.id);
        if (lockExists === 0) {
          const now = new Date();
          if (!app.activationExpiresAt || app.activationExpiresAt.getTime() <= now.getTime()) {
            const expiredAggregate = this.toDomain(app);
            expiredAggregate.expire();
            const domainEvents = this.createDomainEventOutboxItems(expiredAggregate, app.status, userId);
            expiredAggregate.clearEvents();
            await this.audit(app, 'ACTIVATION_EXPIRED', userId, { recoveredStaleActivation: true });
            await this.model.updateOne(
              {
                _id: app.id,
                status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS,
                $or: [
                  { activationExpiresAt: null },
                  { activationExpiresAt: { $exists: false } },
                  { activationExpiresAt: { $lte: now } },
                ],
              },
              {
                $set: { status: SellerApplicationStatus.EXPIRED, statusChangedAt: now },
                $push: {
                  domainEventOutbox: { $each: domainEvents },
                  audit: {
                    action: 'ACTIVATION_EXPIRED',
                    actorId: userId,
                    details: { recoveredStaleActivation: true, status: SellerApplicationStatus.EXPIRED },
                    at: now,
                  },
                },
                $inc: { __v: 1 },
              },
            );
          } else {
            const retryAggregate = this.toDomain(app);
            retryAggregate.retryActivation();
            const domainEvents = this.createDomainEventOutboxItems(retryAggregate, app.status, userId);
            retryAggregate.clearEvents();
            await this.audit(app, 'ACTIVATION_RECOVERABLE_RETRY', userId, { reason: 'No active processing lock and account is not yet a seller.' });
            await this.model.updateOne(
              {
                _id: app.id,
                status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS,
                activationExpiresAt: { $gt: now },
              },
              {
                $set: { status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING, statusChangedAt: now },
                $push: {
                  domainEventOutbox: { $each: domainEvents },
                  audit: {
                    action: 'ACTIVATION_RECOVERABLE_RETRY',
                    actorId: userId,
                    details: { reason: 'No active processing lock and account is not yet a seller.', status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING },
                    at: now,
                  },
                },
                $inc: { __v: 1 },
              },
            );
          }

          app = await this.model.findById(app.id);
          if (!app) return { status: 'NOT_AVAILABLE' };
        }
      }
    }

    if (
      app.status === SellerApplicationStatus.APPROVED_ACTIVATION_PENDING &&
      (!app.activationExpiresAt || app.activationExpiresAt.getTime() <= Date.now())
    ) {
      const now = new Date();
      const expiredAggregate = this.toDomain(app);
      expiredAggregate.expire();
      const domainEvents = this.createDomainEventOutboxItems(expiredAggregate, app.status, userId);
      expiredAggregate.clearEvents();
      await this.audit(app, 'ACTIVATION_EXPIRED', userId, { activationWindowExpired: true });
      await this.model.updateOne(
        {
          _id: app.id,
          status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
          $or: [
            { activationExpiresAt: null },
            { activationExpiresAt: { $exists: false } },
            { activationExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: { status: SellerApplicationStatus.EXPIRED, statusChangedAt: now },
          $push: {
            domainEventOutbox: { $each: domainEvents },
            audit: {
              action: 'ACTIVATION_EXPIRED',
              actorId: userId,
              details: { status: SellerApplicationStatus.EXPIRED },
              at: now,
            },
          },
          $inc: { __v: 1 },
        },
      );
      app = await this.model.findById(app.id);
      if (!app) return { status: 'NOT_AVAILABLE' };
      if (app.status === SellerApplicationStatus.EXPIRED) {
        return { status: app.status, canReapply: false };
      }
    }

    return {
      status: app.status,
      expiresAt: app.activationExpiresAt,
      approvedAt: app.decidedAt,
    };
  }

  async requestActivationOtp(userId: string, requestedChannel?: 'EMAIL' | 'SMS') {
    await this.getApplicant(userId);
    const app = await this.model.findOne({
      applicantUserId: userId,
      status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
    }).sort({ decidedAt: -1 });

    if (!app) {
      throw new NotFoundException('Approved seller activation not found.');
    }

    if (!app.activationExpiresAt || app.activationExpiresAt.getTime() <= Date.now()) {
      await this.withApplicationMutationLease(app.id, async lease => {
        const latest = await this.model.findOne({ _id: app.id, applicantUserId: userId, status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING });
        if (latest && (!latest.activationExpiresAt || latest.activationExpiresAt.getTime() <= Date.now())) {
          const aggregate = this.toDomain(latest);
          aggregate.expire();
          this.queueDomainEvents(latest, aggregate, userId);
          latest.status = aggregate.getStatus();
          latest.statusChangedAt = new Date();
          await this.audit(latest, 'ACTIVATION_EXPIRED', userId);
          lease.assertActive();
          await latest.save();
        }
      });
      throw new ConflictException('Seller activation is expired or unavailable.');
    }

    return this.requestContactOtp(userId, app.id, requestedChannel, 'SELLER_ACTIVATION');
  }

  async completeActivation(userId: string, dto: CompleteSellerActivationDto) {
    const app = await this.model.findOne({
      applicantUserId: userId,
      status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
    });
    if (
      !app
    ) {
      throw new NotFoundException('Approved seller activation not found.');
    }
    if (
      !app.activationExpiresAt
    ) {
      throw new ConflictException('Seller activation expiry is missing; administrator reconciliation is required.');
    }
    if (app.activationExpiresAt.getTime() <= Date.now()) {
      await this.withApplicationMutationLease(app.id, async lease => {
        const latest = await this.model.findOne({ _id: app.id, applicantUserId: userId, status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING });
        if (latest?.activationExpiresAt && latest.activationExpiresAt.getTime() <= Date.now()) {
          const expiredAggregate = this.toDomain(latest);
          expiredAggregate.expire();
          this.queueDomainEvents(latest, expiredAggregate, userId);
          latest.status = expiredAggregate.getStatus();
          latest.statusChangedAt = new Date();
          await this.audit(latest, 'ACTIVATION_EXPIRED', userId);
          lease.assertActive();
          await latest.save();
        }
      });
      throw new ConflictException('Seller activation has expired. The existing application record must be removed before a new application can be created.');
    }
    if (
      dto.acceptedTerms !== true
    ) {
      throw new BadRequestException('Seller terms must be accepted.');
    }
    // Validate all user-controlled credentials before touching the one-time challenge.
    await this.userService.validateSellerActivationCredentials(userId, dto.username, dto.password);

    const lockKey = 'seller-activation:lock:' + app.id;
    const lockToken = randomUUID();
    const lock = await this.redis.set(lockKey, lockToken, 'EX', 600, 'NX');
    if (
      lock !== 'OK'
    ) {
      throw new ConflictException('Activation is already being processed.');
    }
    try {
      const current = await this.model.findOne({ _id: app.id, status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING });
      if (
        !current
      ) {
        throw new ConflictException('Activation was already consumed.');
      }
      // Consume OTP only after validation, lock acquisition and state re-check.
      const proof = await this.consumeOtp(userId, app.id, dto.requestId, dto.code, 'SELLER_ACTIVATION');
      const operationId = randomUUID();
      const activationAggregate = this.toDomain(current); activationAggregate.startActivation();
      this.queueDomainEvents(current, activationAggregate, userId);
      current.status = activationAggregate.getStatus();
      current.statusChangedAt = new Date();
      await this.audit(current, 'ACTIVATION_STARTED', userId, { operationId, channel: proof.channel });
      await current.save();
      // Persist the legacy identity projection first. If PCC persistence is
      // temporarily unavailable, ACTIVATION_IN_PROGRESS remains durable and
      // the recovery worker completes the PCC Role/Level assignment from this
      // approved, OTP-consumed workflow state.
      const promoted = await this.userService.completeSellerActivationFromApprovedApplication(
        userId,
        dto.username,
        dto.password,
      );
      await this.pccUsers.provisionSellerAccessFromApprovedApplication({
        userId,
        applicationId: current.id,
        approvedBy: current.activationApprovedBy!,
        reason: 'Approved Seller Application completed with verified activation proof.',
        idempotencyKey: 'seller-application-activation:' + current.id,
      });
      const effectiveAccess = await this.pccUsers.getEffectiveAccessProfile(userId);
      if (!effectiveAccess
        || !effectiveAccess.roles.some(role => role.key === UserRole.SELLER)
        || !effectiveAccess.levels.some(level => level.key === 'SELLER.NEW')) {
        throw new UnauthorizedException('Seller Role and initial Level are not committed in PCC.');
      }
      const control = await this.pccUsers.getAccountControlProfile(userId);
      if (!control || control.status !== AccountControlStatus.ACTIVE
        || !Number.isSafeInteger(control.version) || control.version < 1) {
        throw new UnauthorizedException('Seller account is not active under PCC account-control policy.');
      }
      const token = await this.jwt.signAsync({
        sub: userId,
        role: UserRole.SELLER,
        pccVer: control.version,
        jti: randomUUID(),
        ver: await this.tokenRevocation.getCurrentVersion(userId),
      });
      const completedAggregate = this.toDomain(current); completedAggregate.completeActivation();
      this.queueDomainEvents(current, completedAggregate, userId);
      current.status = completedAggregate.getStatus();
      current.statusChangedAt = new Date();
      current.activatedAt = completedAggregate.toPrimitives().activatedAt;
      await this.audit(current, 'ACTIVATION_COMPLETED', userId, { operationId });
      await current.save();
      return { accessToken: token, user: promoted, application: this.publicView(current) };
    } catch (error) {
      const currentUser = await this.users.findById(UserId.createFromPlain(userId));
      if (currentUser?.getRole().getValue() !== UserRole.SELLER) {
        // Persist recovery evidence before rolling the saga back. If the audit
        // sink is unavailable, leave the in-progress state for the reconciler.
        await this.lifecycleAudit.record({
          operation: 'seller_application.lifecycle.activation_retryable_failure',
          applicationId: app.id,
          actorId: userId,
          method: 'INTERNAL',
          route: 'lifecycle/activation-retryable-failure',
          evidenceType: 'PRE_COMMIT_INTENT',
          outcome: 'ATTEMPTED',
          statusCode: 102,
          durationMs: 0,
          correlationId: currentSellerApplicationCorrelationId() ?? randomUUID(),
        });
        const retryApplication = await this.model.findOne({ _id: app.id, status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS });
        if (retryApplication) {
          try {
            const retryAggregate = this.toDomain(retryApplication);
            retryAggregate.retryActivation();
            const domainEvents = this.createDomainEventOutboxItems(retryAggregate, retryApplication.status, userId);
            retryAggregate.clearEvents();
            await this.model.updateOne(
              { _id: app.id, status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS, activationExpiresAt: { $gt: new Date() } },
              {
                $set: { status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING, statusChangedAt: new Date() },
                $push: { domainEventOutbox: { $each: domainEvents } },
                $inc: { __v: 1 },
              },
            );
          } catch {
            // If the activation window expired during rollback, leave the
            // in-progress record for the reconciler to expire fail-closed.
          }
        }
      }
      throw error;
    } finally {
      // Only the owner of this lease may release it; never delete a newer worker's lock.
      await this.redis.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
        1,
        lockKey,
        lockToken,
      );
    }
  }

  async declineActivation(userId: string) {
    const app = await this.model.findOne({
      applicantUserId: userId,
      status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
    });
    if (!app) {
      throw new NotFoundException('Seller activation not found.');
    }

    // Share the exact activation lease with completeActivation. Redis serializes
    // normal requests across replicas; Mongo's conditional single-document
    // update below remains the authoritative CAS if a lease expires or a
    // process pauses unexpectedly.
    const lockKey = 'seller-activation:lock:' + app.id;
    const lockToken = randomUUID();
    const lock = await this.redis.set(lockKey, lockToken, 'EX', 600, 'NX');
    if (lock !== 'OK') {
      throw new ConflictException('Seller activation is already being processed.');
    }

    try {
      const current = await this.model.findOne({
        _id: app._id,
        applicantUserId: userId,
        status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
      });
      if (!current) {
        throw new ConflictException('Seller activation state changed; reload and retry.');
      }

      const now = new Date();
      if (!current.activationExpiresAt || current.activationExpiresAt.getTime() <= now.getTime()) {
        throw new ConflictException('Seller activation has expired or is unavailable.');
      }

      const aggregate = this.toDomain(current);
      aggregate.declineActivation();
      const domainEvents = this.createDomainEventOutboxItems(aggregate, current.status, userId);
      // This aggregate is request-scoped and is discarded after the outbox
      // payload is copied. Clearing its in-memory event buffer is unnecessary;
      // the durable outbox is the source of truth from this point onward.

      // Keep the independently signed lifecycle evidence as a prerequisite.
      // Its embedded audit entry and the state + Domain Event Outbox are then
      // committed together by the atomic Mongo update.
      await this.audit(current, 'ACTIVATION_DECLINED', userId);
      const auditEntry = current.audit[current.audit.length - 1];

      const updated = await this.model.findOneAndUpdate(
        {
          _id: current._id,
          applicantUserId: userId,
          status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
          activationExpiresAt: { $gt: now },
          retentionCleanupQueued: { $ne: true },
          __v: current.__v,
        },
        {
          $set: {
            status: SellerApplicationStatus.DECLINED,
            statusChangedAt: now,
            lastActivityAt: current.lastActivityAt ?? now,
          },
          $inc: { __v: 1 },
          $push: {
            domainEventOutbox: { $each: domainEvents },
            audit: auditEntry,
          },
        },
        { returnDocument: 'after' },
      );

      if (!updated) {
        throw new ConflictException('Seller activation state changed; reload and retry.');
      }

      return { status: updated.status };
    } finally {
      // Never release a lock acquired by another replica after this lease expires.
      await this.redis.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
        1,
        lockKey,
        lockToken,
      );
    }
  }

  /**
   * Expire approved activation windows in a bounded background batch.
   * Listing applications remains a read-only operation.
   */
  @Cron('0 * * * * *')
  async expirePendingSellerActivations(): Promise<void> {
    const now = new Date();
    const expiredApplications = await this.model.find({
      status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
      $or: [
        { activationExpiresAt: null },
        { activationExpiresAt: { $exists: false } },
        { activationExpiresAt: { $lte: now } },
      ],
    }).limit(100);

    for (const application of expiredApplications) {
      const expiredAggregate = this.toDomain(application);
      expiredAggregate.expire();
      const domainEvents = this.createDomainEventOutboxItems(expiredAggregate, application.status, 'system');
      expiredAggregate.clearEvents();
      await this.audit(application, 'ACTIVATION_EXPIRED', 'system', { source: 'activation_expiry_cron' });
      await this.model.updateOne(
        {
          _id: application._id,
          status: SellerApplicationStatus.APPROVED_ACTIVATION_PENDING,
          $or: [
            { activationExpiresAt: null },
            { activationExpiresAt: { $exists: false } },
            { activationExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: { status: SellerApplicationStatus.EXPIRED, statusChangedAt: now },
          $push: {
            domainEventOutbox: { $each: domainEvents },
            audit: {
              action: 'ACTIVATION_EXPIRED',
              actorId: 'system',
              details: { status: SellerApplicationStatus.EXPIRED },
              at: now,
            },
          },
          $inc: { __v: 1 },
        },
      );
    }
  }

  /**
   * Retention policy: all non-completed applications expire 30 days after
   * their last meaningful activity. DRAFTs are silently removed; every other
   * status receives an expiry notice before PII/files are detached.
   */
  @Cron('0 */5 * * * *')
  async expireInactiveSellerApplications(): Promise<void> {
    const now = new Date();
    const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const candidates = await this.model.find({
      status: { $ne: SellerApplicationStatus.COMPLETED },
      retentionCleanupQueued: { $ne: true },
      $or: [
        { lastActivityAt: { $lte: cutoff } },
        { lastActivityAt: { $exists: false }, updatedAt: { $lte: cutoff } },
        { lastActivityAt: { $exists: false }, updatedAt: { $exists: false }, createdAt: { $lte: cutoff } },
      ],
    }).limit(100);

    for (const app of candidates) {
      const currentStatus = app.status;
      if (currentStatus === SellerApplicationStatus.COMPLETED) continue;
      const isDraft = currentStatus === SellerApplicationStatus.DRAFT;
      const nowForRecord = new Date();
      const cleanupItems = (app.documentRefs ?? [])
        .filter((document: any) => typeof document.storageKey === 'string' && document.storageKey.length > 0)
        .map((document: any) => ({ cleanupId: randomUUID(), storageKey: document.storageKey, status: 'PENDING', attempts: 0, nextAttemptAt: nowForRecord, createdAt: nowForRecord }));

      if (isDraft) {
        await this.audit(app, 'DRAFT_RETENTION_QUEUED', 'system', { reason: '30 days without meaningful activity' });
        await this.model.updateOne(
          { _id: app._id, status: SellerApplicationStatus.DRAFT, retentionCleanupQueued: { $ne: true }, $or: [
            { lastActivityAt: { $lte: cutoff } },
            { lastActivityAt: { $exists: false }, updatedAt: { $lte: cutoff } },
            { lastActivityAt: { $exists: false }, updatedAt: { $exists: false }, createdAt: { $lte: cutoff } },
          ] },
          {
            $set: { profile: {}, documentRefs: [], verifiedChannel: null, verifiedContact: null, audit: [], retentionCleanupQueued: true },
            $inc: { __v: 1 },
            $push: {
              domainEventOutbox: this.createLifecycleDomainEventOutboxItem(
                app.id, 'APPLICATION_RETENTION_EXPIRED', 'system', currentStatus, 'DRAFT_RETENTION_QUEUED', nowForRecord,
              ),
              ...(cleanupItems.length ? { documentCleanupOutbox: { $each: cleanupItems } } : {}),
            },
          },
        );
        // Even when no files exist, the shared finalizer removes the draft
        // and its sensitive-access audit rows together.
        continue;
      }

      const alreadyQueued = (app.notificationOutbox ?? []).some((event: any) => event.type === 'EXPIRED');
      if (alreadyQueued) continue;
      await this.audit(app, 'APPLICATION_RETENTION_EXPIRED', 'system', { previousStatus: currentStatus, reason: '30 days without meaningful activity' });
      await this.model.updateOne(
        { _id: app._id, status: currentStatus, retentionCleanupQueued: { $ne: true }, $or: [
            { lastActivityAt: { $lte: cutoff } },
            { lastActivityAt: { $exists: false }, updatedAt: { $lte: cutoff } },
            { lastActivityAt: { $exists: false }, updatedAt: { $exists: false }, createdAt: { $lte: cutoff } },
          ], notificationOutbox: { $not: { $elemMatch: { type: 'EXPIRED' } } } },
        {
          $set: { status: SellerApplicationStatus.EXPIRED, statusChangedAt: nowForRecord, retentionCleanupQueued: true },
          $inc: { __v: 1 },
          $push: {
            audit: { action: 'APPLICATION_RETENTION_EXPIRED', actorId: 'system', details: { previousStatus: currentStatus, status: SellerApplicationStatus.EXPIRED, reason: '30 days without meaningful activity' }, at: nowForRecord },
            domainEventOutbox: this.createLifecycleDomainEventOutboxItem(
              app.id, 'APPLICATION_RETENTION_EXPIRED', 'system', currentStatus,
              SellerApplicationStatus.EXPIRED, nowForRecord,
            ),
            notificationOutbox: {
              eventId: randomUUID(),
              type: 'EXPIRED',
              messageReason: currentStatus === SellerApplicationStatus.REJECTED
                ? 'The application was rejected because: ' + sanitizeDecisionReason(app.decisionReason || 'the submitted information did not meet the requirements') + '. The 30-day retention period has now elapsed.'
                : 'The application was not updated or acted upon for 30 days.',
              status: 'PENDING',
              attempts: 0,
              nextAttemptAt: nowForRecord,
              createdAt: nowForRecord,
            },
          },
        },
      );
    }
  }

  /**
   * Reconcile activation sagas abandoned by a process crash. A long lease and
   * an age check prevent a healthy in-flight request from being reset.
   */
  @Cron('0 * * * * *')
  async reconcileStaleActivations(): Promise<void> {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - 12 * 60 * 1000);
    const candidates = await this.model.find({
      status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS,
      updatedAt: { $lte: staleBefore },
    }).limit(50);

    for (const application of candidates) {
      const lockExists = await this.redis.exists(
        'seller-activation:lock:' + application.id,
      );
      if (lockExists > 0) continue;

      const applicant = await this.users.findById(
        UserId.createFromPlain(application.applicantUserId),
      );
      if (!applicant) continue;
      // ACTIVATION_IN_PROGRESS is durable evidence that the approved workflow
      // consumed its activation proof. If the legacy projection committed but
      // PCC did not, recovery may finish only the canonical Seller Role/Level
      // assignment; it never infers an assignment from a legacy role alone.
      if (application.status === SellerApplicationStatus.ACTIVATION_IN_PROGRESS
        && applicant.getRole().getValue() === UserRole.SELLER
        && application.activationApprovedBy) {
        const control = await this.pccUsers.getAccountControlProfile(application.applicantUserId);
        if (control?.status === AccountControlStatus.ACTIVE) {
          await this.pccUsers.provisionSellerAccessFromApprovedApplication({
            userId: application.applicantUserId,
            applicationId: application.id,
            approvedBy: application.activationApprovedBy,
            reason: 'Recovery of an approved Seller activation with committed identity projection.',
            idempotencyKey: 'seller-application-activation:' + application.id,
          });
        }
      }
      const isSeller = await this.isSellerRoleAuthoritative(application.applicantUserId, applicant.getRole().getValue());
      const isExpired =
        !application.activationExpiresAt ||
        application.activationExpiresAt.getTime() <= now.getTime();
      const nextStatus = isSeller
        ? SellerApplicationStatus.COMPLETED
        : isExpired
          ? SellerApplicationStatus.EXPIRED
          : SellerApplicationStatus.APPROVED_ACTIVATION_PENDING;
      const recoveryAction = isSeller
        ? 'ACTIVATION_RECOVERED'
        : isExpired
          ? 'ACTIVATION_EXPIRED'
          : 'ACTIVATION_RECOVERABLE_RETRY';
      const recoveryAggregate = this.toDomain(application);
      if (isSeller) recoveryAggregate.completeActivation();
      else if (isExpired) recoveryAggregate.expire();
      else recoveryAggregate.retryActivation();
      const domainEvents = this.createDomainEventOutboxItems(recoveryAggregate, application.status, 'system');
      recoveryAggregate.clearEvents();
      await this.audit(application, recoveryAction, 'system', { recoveredStaleActivation: true, nextStatus });

      await this.model.updateOne(
        {
          _id: application._id,
          status: SellerApplicationStatus.ACTIVATION_IN_PROGRESS,
          updatedAt: { $lte: staleBefore },
        },
        {
          $set: {
            status: nextStatus,
            statusChangedAt: now,
            ...(isSeller ? { activatedAt: now } : {}),
          },
          $inc: { __v: 1 },
          $push: {
            ...(domainEvents.length ? { domainEventOutbox: { $each: domainEvents } } : {}),
            audit: {
              action: isSeller
                ? 'ACTIVATION_RECOVERED'
                : isExpired
                  ? 'ACTIVATION_EXPIRED'
                  : 'ACTIVATION_RECOVERABLE_RETRY',
              actorId: 'system',
              details: { recoveredStaleActivation: true },
              at: now,
            },
          },
        },
      );

      // On retry the applicant must request a fresh OTP; any old challenge is
      // bound to its requestId and will expire naturally within five minutes.
    }
  }

  /**
   * Re-scan legacy documents created before mandatory malware scanning was
   * introduced. PENDING_SCAN documents stay quarantined until ClamAV returns
   * a definitive clean result; scanner outages leave them pending for retry.
   */
  @Cron('0 * * * * *')
  async rescanLegacyPendingDocuments(): Promise<void> {
    const candidates = await this.model.find({
      documentRefs: { $elemMatch: { reviewStatus: SellerDocumentReviewStatus.PENDING_SCAN, storageKey: { $type: 'string' } } },
    }).limit(25);

    for (const app of candidates) {
      let changed = false;
      for (const document of app.documentRefs as any[]) {
        if (document.reviewStatus !== SellerDocumentReviewStatus.PENDING_SCAN || !document.storageKey) continue;
        const lockKey = 'seller-document-rescan:' + app.id + ':' + document.id;
        const lockToken = randomUUID();
        const acquired = await this.redis.set(lockKey, lockToken, 'EX', 120, 'NX');
        if (acquired !== 'OK') continue;
        try {
          let reason: string | null = null;
          try {
            const bytes = await this.documentStorage.get(document.storageKey);
            const scan = await this.malwareScanner.scan(bytes);
            document.reviewStatus = SellerDocumentReviewStatus.PENDING_REVIEW;
            document.scanEngine = scan.engine;
            document.scannedAt = new Date();
            document.reviewReason = null;
          } catch (error) {
            if (error instanceof BadRequestException) {
              reason = 'MALWARE_DETECTED';
            } else if (error instanceof ServiceUnavailableException) {
              // Scanner outage/timeout is not a clean verdict; keep quarantine.
              continue;
            } else {
              reason = 'PRIVATE_STORAGE_READ_FAILED';
            }
            const storageKey = document.storageKey;
            document.reviewStatus = SellerDocumentReviewStatus.SCAN_FAILED;
            document.storageKey = null;
            document.scanEngine = reason === 'MALWARE_DETECTED' ? 'CLAMAV' : null;
            document.scannedAt = new Date();
            document.reviewReason = reason;
            app.documentCleanupOutbox.push({
              cleanupId: randomUUID(),
              storageKey,
              status: 'PENDING',
              attempts: 0,
              nextAttemptAt: new Date(),
              createdAt: new Date(),
            });
          }
          await this.audit(app, reason ? 'LEGACY_DOCUMENT_SCAN_FAILED' : 'LEGACY_DOCUMENT_RESCAN_CLEAN', 'system', {
            documentId: document.id,
            reason,
          });
          changed = true;
        } finally {
          await this.redis.eval(
            "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
            1,
            lockKey,
            lockToken,
          );
        }
      }
      if (changed) {
        try {
          await app.save();
        } catch (error) {
          // A concurrent aggregate mutation wins the optimistic version check;
          // the next scheduled scan safely retries quarantined documents.
          if ((error as any)?.name !== 'VersionError') throw error;
        }
      }
    }
  }

  /**
   * Outbox claim/ack/retry writes are operational metadata, not aggregate
   * mutations. They use per-item CAS/fencing and deliberately do not advance
   * Mongoose __v, so a concurrent aggregate save cannot fail solely because
   * a background dispatcher updated delivery metadata.
   *
   * Delete encrypted files detached by cancellation, rejection or retention.
   * Storage deletion is idempotent, and failed attempts remain durable for retry.
   */
  @Cron('*/30 * * * * *')
  async dispatchDocumentCleanupOutbox(): Promise<void> {
    for (let processed = 0; processed < 50; processed += 1) {
      const now = new Date();
      const staleLockBefore = new Date(now.getTime() - 2 * 60 * 1000);
      const application = await this.model.findOne({
        documentCleanupOutbox: {
          $elemMatch: {
            $or: [
              { status: { $in: ['PENDING', 'FAILED'] }, nextAttemptAt: { $lte: now } },
              { status: 'PROCESSING', lockedAt: { $lte: staleLockBefore } },
            ],
          },
        },
      }).sort({ createdAt: 1 });

      if (!application) return;

      const candidate = (application.documentCleanupOutbox ?? []).find((item) =>
        ((item.status === 'PENDING' || item.status === 'FAILED') && item.nextAttemptAt <= now) ||
        (item.status === 'PROCESSING' && !!item.lockedAt && item.lockedAt <= staleLockBefore),
      );
      if (!candidate) continue;

      const claimed = await this.model.findOneAndUpdate(
        {
          _id: application._id,
          documentCleanupOutbox: {
            $elemMatch: {
              cleanupId: candidate.cleanupId,
              $or: [
                { status: { $in: ['PENDING', 'FAILED'] }, nextAttemptAt: { $lte: now } },
                { status: 'PROCESSING', lockedAt: { $lte: staleLockBefore } },
              ],
            },
          },
        },
        {
          $set: {
            'documentCleanupOutbox.$.status': 'PROCESSING',
            'documentCleanupOutbox.$.lockedAt': now,
          },
        },
        { returnDocument: 'after' },
      );
      if (!claimed) continue;

      const item = (claimed.documentCleanupOutbox ?? []).find(
        (entry) => entry.cleanupId === candidate.cleanupId,
      ) as SellerApplicationDocumentCleanupItem | undefined;
      if (!item) continue;

      try {
        await this.documentStorage.delete(item.storageKey);
        await this.model.updateOne(
          { _id: claimed._id, 'documentCleanupOutbox.cleanupId': item.cleanupId },
          {
            $set: {
              'documentCleanupOutbox.$.status': 'DELIVERED',
              'documentCleanupOutbox.$.deliveredAt': new Date(),
              'documentCleanupOutbox.$.lockedAt': null,
              'documentCleanupOutbox.$.lastError': null,
            },
          },
        );
      } catch {
        const attempts = item.attempts + 1;
        const markedFailed = attempts >= 8;
        const retryDelayMs = Math.min(60 * 60 * 1000, 30 * 1000 * (2 ** Math.min(attempts, 7)));
        await this.model.updateOne(
          { _id: claimed._id, 'documentCleanupOutbox.cleanupId': item.cleanupId },
          {
            $set: {
              'documentCleanupOutbox.$.status': markedFailed ? 'FAILED' : 'PENDING',
              'documentCleanupOutbox.$.attempts': attempts,
              'documentCleanupOutbox.$.nextAttemptAt': new Date(Date.now() + retryDelayMs),
              'documentCleanupOutbox.$.lockedAt': null,
              'documentCleanupOutbox.$.lastError': 'DOCUMENT_DELETE_FAILED',
            },
          },
        );
      }
    }

    // Delete expired application rows only after every private-file cleanup
    // has succeeded; remove their access-audit rows in the same worker cycle.
    const readyForRetentionDeletion = await this.model.find({
      retentionCleanupQueued: true,
      documentCleanupOutbox: { $not: { $elemMatch: { status: { $in: ['PENDING', 'PROCESSING', 'FAILED'] } } } },
      domainEventOutbox: { $not: { $elemMatch: { status: { $ne: 'PUBLISHED' } } } },
      $or: [
        { status: SellerApplicationStatus.DRAFT },
        { status: { $ne: SellerApplicationStatus.COMPLETED }, notificationOutbox: { $elemMatch: { type: 'EXPIRED', status: 'DELIVERED' } } },
        { status: SellerApplicationStatus.REJECTED, notificationOutbox: { $elemMatch: { type: 'REAPPLY_ALLOWED', status: 'DELIVERED' } } },
      ],
    }).select({ _id: 1 }).limit(100).lean();
    for (const candidate of readyForRetentionDeletion as any[]) {
      // Remove access records first: if this fails, the application remains
      // queued and this finalizer retries on the next scheduled pass.
      await this.lifecycleAudit.record({
        operation: 'seller_application.lifecycle.application_retention_deleted',
        applicationId: String(candidate._id),
        actorId: 'system',
        method: 'INTERNAL',
        route: 'lifecycle/application-retention-deleted',
        evidenceType: 'PRE_COMMIT_INTENT',
        outcome: 'ATTEMPTED',
        statusCode: 102,
        durationMs: 0,
        correlationId: randomUUID(),
      });
      await this.accessAuditModel.deleteMany({ applicationId: String(candidate._id) });
      const deleted = await this.model.deleteOne({
        _id: candidate._id,
        retentionCleanupQueued: true,
        documentCleanupOutbox: { $not: { $elemMatch: { status: { $in: ['PENDING', 'PROCESSING', 'FAILED'] } } } },
        domainEventOutbox: { $not: { $elemMatch: { status: { $ne: 'PUBLISHED' } } } },
        $or: [
          { status: SellerApplicationStatus.DRAFT },
          { status: { $ne: SellerApplicationStatus.COMPLETED }, notificationOutbox: { $elemMatch: { type: 'EXPIRED', status: 'DELIVERED' } } },
          { status: SellerApplicationStatus.REJECTED, notificationOutbox: { $elemMatch: { type: 'REAPPLY_ALLOWED', status: 'DELIVERED' } } },
        ],
      });
      if (!deleted.deletedCount) {
        // The record may have been removed by another replica; no audit rows
        // remain because the idempotent delete above already ran.
        continue;
      }
    }
  }

  /**
   * A controlled, one-shot replay of a terminal event. MongoDB owns the claim;
   * the FAILED -> PROCESSING compare-and-set prevents concurrent operators or
   * automatic workers from replaying the same event at the same time.
   */
  async replayDomainEvent(actorId: string, applicationId: string, eventId: string) {
    await this.assertReviewer(actorId);
    if (!isValidObjectId(applicationId) || typeof eventId !== 'string' || eventId.length < 8 || eventId.length > 128) {
      throw new BadRequestException('Invalid application or event identifier.');
    }
    const lockToken = randomUUID();
    const now = new Date();
    const claimed = await this.model.findOneAndUpdate(
      { _id: applicationId, domainEventOutbox: { $elemMatch: { eventId, status: 'FAILED' } } },
      { $set: {
        'domainEventOutbox.$.status': 'PROCESSING',
        'domainEventOutbox.$.lockedAt': now,
        'domainEventOutbox.$.lockToken': lockToken,
        'domainEventOutbox.$.claimKind': 'MANUAL_REPLAY',
        'domainEventOutbox.$.lastReplayAt': now,
        'domainEventOutbox.$.lastReplayBy': actorId,
      }, $inc: {
        'domainEventOutbox.$.attempts': 1,
        'domainEventOutbox.$.replayCount': 1,
        __v: 1,
      } },
      { returnDocument: 'after' },
    );
    if (!claimed) throw new ConflictException('Domain event is not FAILED or another replay is already in progress.');
    const event = (claimed.domainEventOutbox ?? []).find((item: any) => item.eventId === eventId) as SellerApplicationDomainEventOutboxItem | undefined;
    if (!event) throw new ConflictException('Domain event changed before replay could start.');
    const attempt = Number(event.attempts) || 1;
    const historyBase = { attempt, kind: 'MANUAL_REPLAY' as const, actorId, at: now };
    try {
      const allowedEventNames = new Set([
        'SellerApplicationCreatedEvent', 'SellerApplicationSubmittedEvent',
        'SellerApplicationDecisionRecordedEvent', 'SellerApplicationActivationEvent',
        'SellerApplicationLifecycleEvent',
      ]);
      if (!allowedEventNames.has(event.eventName)) throw new Error('UNSUPPORTED_DOMAIN_EVENT');
      const schemaVersion = event.schemaVersion ?? 1;
      if (schemaVersion !== 1) throw new Error('UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION');
      const payload = allowlistedDomainEventPayload(event.eventName, event.payload);
      await this.eventEmitter.emitAsync(event.eventName, {
        ...payload, eventId: event.eventId, eventName: event.eventName,
        schemaVersion, correlationId: event.correlationId ?? null,
      });
      const history: SellerApplicationDomainEventAttempt = { ...historyBase, outcome: 'PUBLISHED' };
      const acknowledged = await this.model.updateOne(
        { _id: claimed._id, domainEventOutbox: { $elemMatch: { eventId, status: 'PROCESSING', lockToken } } },
        {
          $set: {
            'domainEventOutbox.$.status': 'PUBLISHED',
            'domainEventOutbox.$.publishedAt': new Date(),
            'domainEventOutbox.$.lockedAt': null,
            'domainEventOutbox.$.lockToken': null,
            'domainEventOutbox.$.claimKind': null,
            'domainEventOutbox.$.lastError': null,
            'domainEventOutbox.$.attemptHistory': [
              ...(event.attemptHistory ?? []),
              history,
            ].slice(-50),
          },
        },
      );
      if (!acknowledged.matchedCount) throw new ServiceUnavailableException('Replay was emitted but its acknowledgement could not be committed; lease recovery will reconcile it.');
      return { applicationId, eventId, status: 'PUBLISHED', replayCount: event.replayCount ?? 1, attempt };
    } catch (error) {
      const errorCode = error instanceof Error && ['UNSUPPORTED_DOMAIN_EVENT', 'UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION'].includes(error.message)
        ? error.message : 'PUBLISH_FAILED';
      const history: SellerApplicationDomainEventAttempt = { ...historyBase, outcome: 'FAILED', errorCode };
      const recorded = await this.model.updateOne(
        { _id: claimed._id, domainEventOutbox: { $elemMatch: { eventId, status: 'PROCESSING', lockToken } } },
        {
          $set: {
            'domainEventOutbox.$.status': 'FAILED',
            'domainEventOutbox.$.lockedAt': null,
            'domainEventOutbox.$.lockToken': null,
            'domainEventOutbox.$.claimKind': null,
            'domainEventOutbox.$.lastError': errorCode,
            'domainEventOutbox.$.attemptHistory': [
              ...(event.attemptHistory ?? []),
              history,
            ].slice(-50),
          },
        },
      );
      if (!recorded.matchedCount) throw new ServiceUnavailableException('Replay failure could not be durably recorded; the processing lease will be recovered.');
      throw new ServiceUnavailableException('Domain event replay failed and was recorded for operational review.');
    }
  }

  /**
   * Durable at-least-once domain-event publication. Event IDs are stable
   * idempotency keys: a crash after emission but before acknowledgement may
   * cause redelivery, but cannot silently lose a committed domain event.
   */
  @Cron('*/10 * * * * *')
  async dispatchDomainEventOutboxScheduled(): Promise<void> {
    try {
      await this.dispatchDomainEventOutbox();
    } catch (error) {
      // A transient MongoDB outage must not escape a Nest Scheduler callback.
      // The claimed outbox lease remains durable and is recovered by the next
      // dispatcher pass after MongoDB reconnects; no event is acknowledged here.
      if (!isMongoConnectivityError(error)) throw error;

      const now = Date.now();
      if (now - this.lastDomainEventMongoWarningAt >= 60_000) {
        this.lastDomainEventMongoWarningAt = now;
        Logger.warn(
          'Seller Application domain-event dispatch paused: MongoDB is unavailable; pending claims remain recoverable after lease expiry.',
          SellerApplicationService.name,
        );
      }
    }
  }

  async dispatchDomainEventOutbox(): Promise<void> {
    const allowedEventNames = new Set([
      'SellerApplicationCreatedEvent', 'SellerApplicationSubmittedEvent',
      'SellerApplicationDecisionRecordedEvent', 'SellerApplicationActivationEvent',
      'SellerApplicationLifecycleEvent',
    ]);
    for (let processed = 0; processed < 50; processed += 1) {
      const now = new Date();
      const staleLockBefore = new Date(now.getTime() - 2 * 60 * 1000);
      const staleManualReplayBefore = new Date(now.getTime() - 10 * 60 * 1000);
      const application = await this.model.findOne({
        domainEventOutbox: { $elemMatch: { $or: [
          // FAILED is terminal after the retry budget is exhausted. It must
          // never silently re-enter the automatic delivery queue.
          { status: 'PENDING', nextAttemptAt: { $lte: now } },
          { status: 'PROCESSING', claimKind: { $ne: 'MANUAL_REPLAY' }, lockedAt: { $lte: staleLockBefore } },
          { status: 'PROCESSING', claimKind: 'MANUAL_REPLAY', lockedAt: { $lte: staleManualReplayBefore } },
          { status: 'PROCESSING', lockedAt: null },
          { status: 'PROCESSING', lockedAt: { $exists: false } },
        ] } },
      }).sort({ createdAt: 1 });
      if (!application) return;
      const candidate = (application.domainEventOutbox ?? []).find((item: any) =>
        (item.status === 'PENDING' && item.nextAttemptAt <= now) ||
        (item.status === 'PROCESSING' && (!item.lockedAt || (item.claimKind === 'MANUAL_REPLAY' ? item.lockedAt <= staleManualReplayBefore : item.lockedAt <= staleLockBefore))),
      ) as SellerApplicationDomainEventOutboxItem | undefined;
      if (!candidate) continue;
      // Every claim gets a fresh fencing token. If a worker stalls beyond its
      // lease and another worker reclaims the event, the stale worker cannot
      // acknowledge or reschedule the newer worker's claim.
      const lockToken = randomUUID();
      const claimMutation: any = {
        $set: {
          'domainEventOutbox.$.status': 'PROCESSING',
          'domainEventOutbox.$.lockedAt': now,
          'domainEventOutbox.$.lockToken': lockToken,
          'domainEventOutbox.$.claimKind': 'AUTOMATIC',
        },
      };
      // Keep the exact history we submit in the CAS locally. Mongoose may
      // hydrate the returned document from its pre-update array snapshot when
      // updating a Mixed array through the positional operator; the database
      // write itself is authoritative, not that potentially stale projection.
      let claimedAttemptHistory = [...(candidate.attemptHistory ?? [])];
      if (candidate.status === 'PROCESSING') {
        const recoveryAttempt: SellerApplicationDomainEventAttempt = {
          attempt: (Number(candidate.attempts) || 0) + 1,
          kind: candidate.claimKind === 'MANUAL_REPLAY' ? 'MANUAL_REPLAY' : 'AUTOMATIC',
          actorId: candidate.claimKind === 'MANUAL_REPLAY' ? candidate.lastReplayBy ?? null : null,
          outcome: 'FAILED',
          errorCode: candidate.claimKind === 'MANUAL_REPLAY' ? 'MANUAL_REPLAY_LEASE_EXPIRED' : 'LEASE_EXPIRED_RECOVERED',
          at: now,
        };
        claimedAttemptHistory = [...claimedAttemptHistory, recoveryAttempt].slice(-50);
        claimMutation.$set['domainEventOutbox.$.attemptHistory'] = claimedAttemptHistory;
      }
      const claimed = await this.model.findOneAndUpdate(
        { _id: application._id, domainEventOutbox: { $elemMatch: {
          eventId: candidate.eventId,
          $or: [
            { status: 'PENDING', nextAttemptAt: { $lte: now } },
            { status: 'PROCESSING', claimKind: { $ne: 'MANUAL_REPLAY' }, lockedAt: { $lte: staleLockBefore } },
            { status: 'PROCESSING', claimKind: 'MANUAL_REPLAY', lockedAt: { $lte: staleManualReplayBefore } },
            { status: 'PROCESSING', lockedAt: null },
            { status: 'PROCESSING', lockedAt: { $exists: false } },
          ],
        } } },
        claimMutation,
        { returnDocument: 'after' },
      );
      if (!claimed) continue;
      const event = (claimed.domainEventOutbox ?? []).find((item: any) => item.eventId === candidate.eventId) as SellerApplicationDomainEventOutboxItem | undefined;
      if (!event) continue;
      try {
        if (!allowedEventNames.has(event.eventName)) throw new Error('UNSUPPORTED_DOMAIN_EVENT');
        // Legacy rows without a version are v1; explicit unknown versions fail closed.
        const schemaVersion = event.schemaVersion ?? 1;
        if (schemaVersion !== 1) throw new Error('UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION');
        const payload = allowlistedDomainEventPayload(event.eventName, event.payload);
        await this.eventEmitter.emitAsync(event.eventName, { ...payload, eventId: event.eventId, eventName: event.eventName, schemaVersion, correlationId: event.correlationId ?? null });
        const published = await this.model.updateOne(
          { _id: claimed._id, domainEventOutbox: { $elemMatch: { eventId: event.eventId, status: 'PROCESSING', lockToken } } },
          {
            $set: {
              'domainEventOutbox.$.status': 'PUBLISHED',
              'domainEventOutbox.$.publishedAt': new Date(),
              'domainEventOutbox.$.lockedAt': null,
              'domainEventOutbox.$.lockToken': null,
              'domainEventOutbox.$.claimKind': null,
              'domainEventOutbox.$.lastError': null,
              'domainEventOutbox.$.attemptHistory': [
                ...claimedAttemptHistory,
                {
                  attempt: (Number(event.attempts) || 0) + 1,
                  kind: 'AUTOMATIC',
                  outcome: 'PUBLISHED',
                  at: new Date(),
                },
              ].slice(-50),
            },
          },
        );
        if (!published.matchedCount) throw new Error('DOMAIN_EVENT_STATE_CHANGED_AFTER_PUBLISH');
      } catch (error) {
        const attempts = (Number.isFinite(event.attempts) ? event.attempts : 0) + 1;
        const retryDelayMs = Math.min(60 * 60 * 1000, 15_000 * (2 ** Math.min(attempts, 8)));
        await this.model.updateOne(
          { _id: claimed._id, domainEventOutbox: { $elemMatch: { eventId: event.eventId, status: 'PROCESSING', lockToken } } },
          { $set: {
            'domainEventOutbox.$.status': attempts >= 12 ? 'FAILED' : 'PENDING',
            'domainEventOutbox.$.attempts': attempts,
            'domainEventOutbox.$.nextAttemptAt': new Date(Date.now() + retryDelayMs),
            'domainEventOutbox.$.lockedAt': null,
            'domainEventOutbox.$.lockToken': null,
            'domainEventOutbox.$.claimKind': null,
            'domainEventOutbox.$.lastError': error instanceof Error && error.message === 'UNSUPPORTED_DOMAIN_EVENT'
              ? 'UNSUPPORTED_DOMAIN_EVENT'
              : error instanceof Error && error.message === 'UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION'
                ? 'UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION'
                : 'PUBLISH_FAILED',
            'domainEventOutbox.$.attemptHistory': [
              ...claimedAttemptHistory,
              {
                attempt: attempts,
                kind: 'AUTOMATIC',
                outcome: 'FAILED',
                errorCode: error instanceof Error && ['UNSUPPORTED_DOMAIN_EVENT', 'UNSUPPORTED_DOMAIN_EVENT_SCHEMA_VERSION'].includes(error.message)
                  ? error.message : 'PUBLISH_FAILED',
                at: new Date(),
              },
            ].slice(-50),
          },
        },
        );
      }
    }
  }

  /**
   * Durable notification delivery. The outbox entry is written in the same
   * MongoDB update as the business decision, then claimed atomically by one
   * API replica. Failed deliveries are retried with capped exponential backoff.
   */
  @Cron('*/30 * * * * *')
  async dispatchNotificationOutbox(): Promise<void> {
    for (let processed = 0; processed < 20; processed += 1) {
      const now = new Date();
      const staleLockBefore = new Date(now.getTime() - 2 * 60 * 1000);
      const application = await this.model.findOne({
        notificationOutbox: {
          $elemMatch: {
            $or: [
              { status: { $in: ['PENDING', 'FAILED'] }, nextAttemptAt: { $lte: now } },
              { status: 'PROCESSING', lockedAt: { $lte: staleLockBefore } },
            ],
          },
        },
      }).sort({ createdAt: 1 });

      if (!application) return;

      const candidate = (application.notificationOutbox ?? []).find((item) =>
        ((item.status === 'PENDING' || item.status === 'FAILED') && item.nextAttemptAt <= now) ||
        (item.status === 'PROCESSING' && !!item.lockedAt && item.lockedAt <= staleLockBefore),
      );
      if (!candidate) continue;

      const claimFilter = {
        _id: application._id,
        notificationOutbox: {
          $elemMatch: {
            eventId: candidate.eventId,
            $or: [
              { status: { $in: ['PENDING', 'FAILED'] }, nextAttemptAt: { $lte: now } },
              { status: 'PROCESSING', lockedAt: { $lte: staleLockBefore } },
            ],
          },
        },
      };
      const claimed = await this.model.findOneAndUpdate(
        claimFilter,
        {
          $set: {
            'notificationOutbox.$.status': 'PROCESSING',
            'notificationOutbox.$.lockedAt': now,
          },
        },
        { returnDocument: 'after' },
      );
      if (!claimed) continue;

      const event = (claimed.notificationOutbox ?? []).find(
        (item) => item.eventId === candidate.eventId,
      ) as SellerApplicationNotificationOutboxItem | undefined;
      if (!event) continue;

      try {
        const applicant = await this.users.findById(
          UserId.createFromPlain(claimed.applicantUserId),
        );
        const email = applicant?.getEmail()?.getValue();
        const phone = applicant?.getPhonenumber()?.getValue();

        const expiryMessage = 'Your seller application record has expired after 30 days without meaningful activity. Reason: ' + (event.messageReason || 'The application was inactive for 30 days. You may submit a new application if you still wish to become a seller.');
        const reapplyMessage = 'You may submit a new seller application now. ' +
          (event.messageReason || 'Please review the previous rejection reason and address it in your new application.');
        const message = event.type === 'APPROVED'
          ? 'Your seller application is approved. Sign in to your account and complete seller activation within 15 days.'
          : event.type === 'REAPPLY_ALLOWED'
            ? reapplyMessage
            : event.type === 'EXPIRED'
              ? expiryMessage
              : 'Your seller application was rejected. Sign in to view the decision.';
        const subject = event.type === 'REAPPLY_ALLOWED'
          ? 'You may apply again as a seller'
          : event.type === 'EXPIRED'
            ? 'Seller application expired'
            : event.type === 'APPROVED'
              ? 'Seller activation approved'
              : 'Seller application update';
        // Prefer email. After repeated definitive/ambiguous delivery failures,
        // fall back to SMS when available; at-least-once delivery may duplicate
        // across channels if the email provider accepted but timed out.
        let deliveredChannel: 'EMAIL' | 'SMS';
        if (email && (event.attempts < 3 || !phone)) {
          deliveredChannel = 'EMAIL';
          await this.notifications.sendEmailStrict(email, subject, message);
        } else if (phone) {
          deliveredChannel = 'SMS';
          await this.notifications.sendSmsStrict(phone, message);
        } else if (email) {
          deliveredChannel = 'EMAIL';
          await this.notifications.sendEmailStrict(email, subject, message);
        } else {
          throw new Error('No applicant contact channel is available.');
        }

        if (event.type === 'EXPIRED') {
          // Mark delivery and detach personal data/enqueue file deletion in one
          // Mongo update. A failed write leaves the event retryable, so the
          // finalizer can never delete a record before its cleanup jobs exist.
          const deliveredAt = new Date();
          const cleanupItems = (claimed.documentRefs ?? [])
            .filter((document: any) => typeof document.storageKey === 'string' && document.storageKey.length > 0)
            .map((document: any) => ({ cleanupId: randomUUID(), storageKey: document.storageKey, status: 'PENDING', attempts: 0, nextAttemptAt: deliveredAt, createdAt: deliveredAt }));
          const finalized = await this.model.updateOne(
            {
              _id: claimed._id,
              status: { $ne: SellerApplicationStatus.COMPLETED },
              retentionCleanupQueued: true,
              notificationOutbox: { $elemMatch: { eventId: event.eventId, status: 'PROCESSING' } },
            },
            {
              $set: {
                'notificationOutbox.$.status': 'DELIVERED',
                'notificationOutbox.$.deliveredAt': deliveredAt,
                'notificationOutbox.$.deliveredChannel': deliveredChannel,
                'notificationOutbox.$.lockedAt': null,
                'notificationOutbox.$.lastError': null,
                profile: {},
                businessType: null,
                documentRefs: [],
                verifiedChannel: null,
                verifiedContact: null,
                reviewOwnerId: null,
                decisionActorId: null,
                decisionActorType: null,
                decisionReason: null,
                decidedAt: null,
                activationExpiresAt: null,
                activationApprovedBy: null,
                activatedAt: null,
                retentionCleanupQueued: true,
              },
              ...(cleanupItems.length ? { $push: { documentCleanupOutbox: { $each: cleanupItems } } } : {}),
            },
          );
          if (!finalized.matchedCount) throw new Error('Expired application changed before secure cleanup was queued.');
        } else {
          const delivered = await this.model.updateOne(
            { _id: claimed._id, notificationOutbox: { $elemMatch: { eventId: event.eventId, status: 'PROCESSING' } } },
            {
              $set: {
                'notificationOutbox.$.status': 'DELIVERED',
                'notificationOutbox.$.deliveredAt': new Date(),
                'notificationOutbox.$.deliveredChannel': deliveredChannel,
                'notificationOutbox.$.lockedAt': null,
                'notificationOutbox.$.lastError': null,
              },
            },
          );
          if (!delivered.matchedCount) throw new Error('Notification outbox event changed before delivery could be recorded.');
        }
        // REAPPLY_ALLOWED is finalized by the same retention worker only after
        // every encrypted-file cleanup job has reached DELIVERED.
      } catch {
        const attempts = event.attempts + 1;
        const permanentlyFailed = attempts >= 8;
        const retryDelayMs = Math.min(60 * 60 * 1000, 30 * 1000 * (2 ** Math.min(attempts, 7)));
        await this.model.updateOne(
          { _id: claimed._id, notificationOutbox: { $elemMatch: { eventId: event.eventId, status: 'PROCESSING' } } },
          {
            $set: {
              'notificationOutbox.$.status': permanentlyFailed ? 'FAILED' : 'PENDING',
              'notificationOutbox.$.attempts': attempts,
              'notificationOutbox.$.nextAttemptAt': new Date(Date.now() + retryDelayMs),
              'notificationOutbox.$.lockedAt': null,
              'notificationOutbox.$.lastError': 'DELIVERY_FAILED',
            },
          },
        );
      }
    }
  }

}
