import { AggregateRoot } from '../../../../../Shared/Domain/AggregateRoot.js';
import { ProductSubmissionKind } from '../Enums/ProductSubmissionKind.enum.js';
import { ProductSubmissionStatus } from '../Enums/ProductSubmissionStatus.enum.js';
import { ProductSubmissionActorType } from '../Enums/ProductSubmissionActorType.enum.js';
import { ProductSubmissionPayload } from '../ValueObjects/ProductSubmissionPayload.value-object.js';
import { ProductSubmissionException, ProductSubmissionErrorReason } from '../Exceptions/ProductSubmission.exception.js';
import { CreateProductSubmissionProps, RestoreProductSubmissionProps, ProductSubmissionDecisionProps } from './ProductSubmission.props.js';
import { ProductSubmissionCreatedEvent } from '../Events/ProductSubmissionCreated.event.js';
import { ProductSubmissionSubmittedEvent } from '../Events/ProductSubmissionSubmitted.event.js';
import { ProductSubmissionDecisionRecordedEvent } from '../Events/ProductSubmissionDecisionRecorded.event.js';

export class ProductSubmission extends AggregateRoot {
    private constructor(
        private readonly id: string,
        private readonly sellerId: string,
        private readonly submittedByUserId: string,
        private readonly kind: ProductSubmissionKind,
        private readonly payload: ProductSubmissionPayload,
        private readonly targetMasterProductId: string | null,
        private readonly revision: number,
        private readonly supersedesSubmissionId: string | null,
        private status: ProductSubmissionStatus,
        private decision: ProductSubmissionDecisionProps | null,
        private readonly createdAt: Date,
        private updatedAt: Date,
    ) {
        super();
    }

    static create(props: CreateProductSubmissionProps): ProductSubmission {
        const id = this.required(props.id, ProductSubmissionErrorReason.INVALID_ID);
        const sellerId = this.required(props.sellerId, ProductSubmissionErrorReason.SELLER_REQUIRED);
        const submitterId = this.required(props.submittedByUserId, ProductSubmissionErrorReason.SUBMITTER_REQUIRED);
        if (!Object.values(ProductSubmissionKind).includes(props.kind)) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_TRANSITION, 'kind');
        }
        if (props.kind === ProductSubmissionKind.UPDATE && !props.targetMasterProductId?.trim()) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.MASTER_PRODUCT_REQUIRED_FOR_UPDATE);
        }
        const revision = props.revision ?? 1;
        if (!Number.isSafeInteger(revision) || revision < 1) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_REVISION);
        }
        const now = new Date();
        const submission = new ProductSubmission(
            id, sellerId, submitterId, props.kind,
            ProductSubmissionPayload.create(props.payload),
            props.targetMasterProductId?.trim() || null,
            revision,
            props.supersedesSubmissionId?.trim() || null,
            ProductSubmissionStatus.DRAFT,
            null,
            now,
            now,
        );
        submission.addEvent(new ProductSubmissionCreatedEvent(id, sellerId, props.kind, revision));
        return submission;
    }

    static restore(props: RestoreProductSubmissionProps): ProductSubmission {
        if (props.kind === ProductSubmissionKind.UPDATE && !props.targetMasterProductId?.trim()) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.MASTER_PRODUCT_REQUIRED_FOR_UPDATE);
        }
        const revision = props.revision ?? 1;
        if (!Number.isSafeInteger(revision) || revision < 1) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_REVISION);
        }
        return new ProductSubmission(
            this.required(props.id, ProductSubmissionErrorReason.INVALID_ID),
            this.required(props.sellerId, ProductSubmissionErrorReason.SELLER_REQUIRED),
            this.required(props.submittedByUserId, ProductSubmissionErrorReason.SUBMITTER_REQUIRED),
            props.kind,
            ProductSubmissionPayload.create(props.payload),
            props.targetMasterProductId?.trim() || null,
            revision,
            props.supersedesSubmissionId?.trim() || null,
            props.status,
            props.decision ?? null,
            props.createdAt,
            props.updatedAt,
        );
    }

    submitForReview(): void {
        this.ensureStatus(ProductSubmissionStatus.DRAFT);
        this.status = ProductSubmissionStatus.PENDING_REVIEW;
        this.touch();
        this.addEvent(new ProductSubmissionSubmittedEvent(this.id, this.sellerId, this.submittedByUserId, this.revision));
    }

    beginReview(): void {
        this.ensureStatus(ProductSubmissionStatus.PENDING_REVIEW);
        this.status = ProductSubmissionStatus.IN_REVIEW;
        this.touch();
    }

    beginMatching(): void {
        this.ensureStatus(ProductSubmissionStatus.IN_REVIEW);
        this.status = ProductSubmissionStatus.MATCHING;
        this.touch();
    }

    awaitApproval(): void {
        this.ensureStatus(ProductSubmissionStatus.MATCHING);
        this.status = ProductSubmissionStatus.AWAITING_APPROVAL;
        this.touch();
    }

    approve(actorId: string, actorType: ProductSubmissionActorType): void {
        this.ensureStatus(ProductSubmissionStatus.AWAITING_APPROVAL);
        this.recordDecision(ProductSubmissionStatus.APPROVED, actorId, actorType);
    }

    reject(actorId: string, actorType: ProductSubmissionActorType, reason: string): void {
        this.ensureDecisionReason(reason);
        if (![ProductSubmissionStatus.IN_REVIEW, ProductSubmissionStatus.MATCHING, ProductSubmissionStatus.AWAITING_APPROVAL].includes(this.status)) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_TRANSITION, this.status);
        }
        this.recordDecision(ProductSubmissionStatus.REJECTED, actorId, actorType, reason.trim());
    }

    requestChanges(actorId: string, actorType: ProductSubmissionActorType, reason: string): void {
        this.ensureDecisionReason(reason);
        if (![ProductSubmissionStatus.IN_REVIEW, ProductSubmissionStatus.MATCHING, ProductSubmissionStatus.AWAITING_APPROVAL].includes(this.status)) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_TRANSITION, this.status);
        }
        this.recordDecision(ProductSubmissionStatus.NEEDS_CHANGES, actorId, actorType, reason.trim());
    }

    cancel(requestedByUserId: string): void {
        if (requestedByUserId !== this.submittedByUserId) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.ACTOR_REQUIRED);
        }
        if (![ProductSubmissionStatus.DRAFT, ProductSubmissionStatus.PENDING_REVIEW, ProductSubmissionStatus.NEEDS_CHANGES].includes(this.status)) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_TRANSITION, this.status);
        }
        this.status = ProductSubmissionStatus.CANCELLED;
        this.touch();
    }

    private recordDecision(status: ProductSubmissionStatus, actorId: string, actorType: ProductSubmissionActorType, reason?: string): void {
        const normalizedActorId = actorId?.trim();
        if (!normalizedActorId || !Object.values(ProductSubmissionActorType).includes(actorType)) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.ACTOR_REQUIRED);
        }
        this.status = status;
        this.decision = {
            actorId: normalizedActorId,
            actorType,
            ...(reason ? { reason } : {}),
            decidedAt: new Date(),
        };
        this.touch();
        this.addEvent(new ProductSubmissionDecisionRecordedEvent(this.id, status, normalizedActorId, actorType, reason ?? null));
    }

    private ensureDecisionReason(reason: string): void {
        if (!reason?.trim()) throw ProductSubmissionException.ex(ProductSubmissionErrorReason.REASON_REQUIRED);
        if (reason.trim().length > 2000) throw ProductSubmissionException.ex(ProductSubmissionErrorReason.FIELD_TOO_LONG, 'reason');
    }

    private ensureStatus(expected: ProductSubmissionStatus): void {
        if (this.status !== expected) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_TRANSITION, `${this.status} -> ${expected}`);
        }
    }

    private static required(value: string, reason: ProductSubmissionErrorReason): string {
        const normalized = value?.trim();
        if (!normalized) throw ProductSubmissionException.ex(reason);
        return normalized;
    }

    private touch(): void {
        this.updatedAt = new Date();
    }

    getId(): string { return this.id; }
    getSellerId(): string { return this.sellerId; }
    getSubmittedByUserId(): string { return this.submittedByUserId; }
    getKind(): ProductSubmissionKind { return this.kind; }
    getPayload(): ProductSubmissionPayload { return ProductSubmissionPayload.create(this.payload.toPrimitives()); }
    getTargetMasterProductId(): string | null { return this.targetMasterProductId; }
    getRevision(): number { return this.revision; }
    getSupersedesSubmissionId(): string | null { return this.supersedesSubmissionId; }
    getStatus(): ProductSubmissionStatus { return this.status; }
    getDecision(): ProductSubmissionDecisionProps | null { return this.decision ? { ...this.decision, decidedAt: new Date(this.decision.decidedAt) } : null; }
    getCreatedAt(): Date { return new Date(this.createdAt); }
    getUpdatedAt(): Date { return new Date(this.updatedAt); }
}
