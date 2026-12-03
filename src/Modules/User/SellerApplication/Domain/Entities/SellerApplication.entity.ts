import { AggregateRoot } from '../../../../../Shared/Domain/AggregateRoot.js';
import { SellerApplicationStatus as Status } from '../Enums/SellerApplicationStatus.enum.js';
import { SellerApplicationActorType as Actor } from '../Enums/SellerApplicationActorType.enum.js';
import {
  SellerApplicationException as Error,
  SellerApplicationErrorReason as Reason,
} from '../Exceptions/SellerApplication.exception.js';
import { SellerApplicationProfile } from '../ValueObjects/SellerApplicationProfile.value-object.js';
import {
  SellerApplicationDocument,
  SellerApplicationDocumentProps,
} from '../ValueObjects/SellerApplicationDocument.value-object.js';
import {
  SellerApplicationDecision,
  SellerApplicationDecisionProps,
} from '../ValueObjects/SellerApplicationDecision.value-object.js';
import { SellerApplicationProps } from './SellerApplication.props.js';
import { SellerApplicationCreatedEvent } from '../Events/SellerApplicationCreated.event.js';
import { SellerApplicationSubmittedEvent } from '../Events/SellerApplicationSubmitted.event.js';
import { SellerApplicationDecisionRecordedEvent } from '../Events/SellerApplicationDecisionRecorded.event.js';
import { SellerApplicationActivationEvent } from '../Events/SellerApplicationActivation.event.js';

const EDITABLE = [
  Status.DRAFT,
  Status.CONTACT_VERIFICATION_PENDING,
  Status.CHANGES_REQUESTED,
];

const REVIEWABLE = [Status.PENDING_REVIEW, Status.IN_REVIEW];

export class SellerApplication extends AggregateRoot {
  private constructor(private readonly props: SellerApplicationProps) {
    super();
  }

  static create(id: string, applicantUserId: string): SellerApplication {
    if (!id?.trim()) {
      throw Error.ex(Reason.INVALID_ID);
    }

    if (!applicantUserId?.trim()) {
      throw Error.ex(Reason.APPLICANT_REQUIRED);
    }

    const now = new Date();
    const application = new SellerApplication({
      id: id.trim(),
      applicantUserId: applicantUserId.trim(),
      status: Status.DRAFT,
      profile: {},
      documentRefs: [],
      verifiedChannel: null,
      verifiedContact: null,
      reviewOwnerId: null,
      decision: null,
      activationExpiresAt: null,
      activationApprovedBy: null,
      activatedAt: null,
      submittedAt: null,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });

    application.addEvent(
      new SellerApplicationCreatedEvent(
        application.props.id,
        application.props.applicantUserId,
      ),
    );

    return application;
  }

  static restore(props: SellerApplicationProps): SellerApplication {
    if (!props.id?.trim() || !props.applicantUserId?.trim()) {
      throw Error.ex(Reason.INVALID_ID);
    }

    if (!Object.values(Status).includes(props.status)) {
      throw Error.ex(Reason.INVALID_STATUS);
    }

    if (!Number.isSafeInteger(props.revision) || props.revision < 1) {
      throw Error.ex(Reason.INVALID_REVISION);
    }

    const profile = SellerApplicationProfile.create(props.profile ?? {});
    const documents = (props.documentRefs ?? []).map((document) =>
      SellerApplicationDocument.create(document).toPrimitives(),
    );
    const decision = props.decision
      ? SellerApplicationDecision.create(props.decision).toPrimitives()
      : null;

    return new SellerApplication({
      ...props,
      profile: profile.toPrimitives(),
      documentRefs: documents,
      decision,
      createdAt: new Date(props.createdAt),
      updatedAt: new Date(props.updatedAt),
    });
  }

  updateProfile(profile: Record<string, unknown>): void {
    this.ensureEditable();
    this.props.profile = {
      ...this.props.profile,
      ...SellerApplicationProfile.create(profile).toPrimitives(),
    };
    this.touch();
  }

  replaceProfile(profile: Record<string, unknown>): void {
    this.ensureEditable();
    this.props.profile = SellerApplicationProfile.create(profile).toPrimitives();
    this.touch();
  }

  addDocument(document: SellerApplicationDocumentProps): void {
    this.ensureEditable();

    const valueObject = SellerApplicationDocument.create(document);

    if (this.props.documentRefs.some((item) => item.id === valueObject.getId())) {
      throw Error.ex(Reason.DOCUMENT_INVALID, 'duplicate');
    }

    if (this.props.documentRefs.length >= 10) {
      throw Error.ex(Reason.DOCUMENT_LIMIT_EXCEEDED);
    }

    this.props.documentRefs.push(valueObject.toPrimitives());
    this.touch();
  }

  removeDocument(id: string): SellerApplicationDocumentProps {
    this.ensureEditable();

    const index = this.props.documentRefs.findIndex((item) => item.id === id);
    if (index < 0) {
      throw Error.ex(Reason.DOCUMENT_NOT_FOUND);
    }

    const document = this.props.documentRefs[index];
    if (!document) {
      throw Error.ex(Reason.DOCUMENT_NOT_FOUND);
    }

    this.props.documentRefs.splice(index, 1);
    this.touch();

    return {
      ...document,
      uploadedAt: new Date(document.uploadedAt),
    };
  }

  requestContactVerification(_channel: 'EMAIL' | 'SMS'): void {
    this.ensureEditable();
    this.props.status = Status.CONTACT_VERIFICATION_PENDING;
    this.touch();
  }

  verifyContact(channel: 'EMAIL' | 'SMS', contact: string): void {
    this.ensureEditable();

    if (!contact?.trim()) {
      throw Error.ex(Reason.CONTACT_PROOF_REQUIRED);
    }

    this.props.verifiedChannel = channel;
    this.props.verifiedContact = contact.trim();
    this.touch();
  }

  submitForReview(): void {
    this.ensureEditable();

    if (SellerApplicationProfile.create(this.props.profile).isEmpty()) {
      throw Error.ex(Reason.PROFILE_REQUIRED);
    }

    if (!this.props.verifiedChannel || !this.props.verifiedContact) {
      throw Error.ex(Reason.CONTACT_PROOF_REQUIRED);
    }

    if (this.props.documentRefs.length === 0) {
      throw Error.ex(Reason.DOCUMENT_REQUIRED);
    }

    this.props.status = Status.PENDING_REVIEW;
    this.props.submittedAt = new Date();
    this.props.revision++;
    this.props.decision = null;
    this.props.reviewOwnerId = null;
    this.touch();

    this.addEvent(
      new SellerApplicationSubmittedEvent(
        this.props.id,
        this.props.applicantUserId,
        this.props.revision,
      ),
    );
  }

  beginReview(actorId: string): void {
    this.ensureActor(actorId);

    if (!REVIEWABLE.includes(this.props.status)) {
      this.invalid(Status.IN_REVIEW);
    }

    this.props.status = Status.IN_REVIEW;
    this.props.reviewOwnerId = actorId.trim();
    this.touch();
  }

  requestChanges(actorId: string, actorType: Actor, reason: string): void {
    this.recordDecision(Status.CHANGES_REQUESTED, actorId, actorType, reason);
  }

  approve(
    actorId: string,
    actorType: Actor,
    expiresAt: Date,
    reason: string | null = null,
  ): void {
    this.ensureActor(actorId);

    if (!REVIEWABLE.includes(this.props.status)) {
      this.invalid(Status.APPROVED_ACTIVATION_PENDING);
    }

    if (!(expiresAt instanceof Date) || expiresAt.getTime() <= Date.now()) {
      throw Error.ex(Reason.ACTIVATION_EXPIRED);
    }

    this.props.status = Status.APPROVED_ACTIVATION_PENDING;
    this.props.activationApprovedBy = actorId.trim();
    this.props.activationExpiresAt = new Date(expiresAt);
    this.props.decision = SellerApplicationDecision.create({
      actorId,
      actorType,
      reason,
      decidedAt: new Date(),
    }).toPrimitives();
    this.touch();

    this.addEvent(
      new SellerApplicationDecisionRecordedEvent(
        this.props.id,
        this.props.status,
        actorId.trim(),
        actorType,
        reason,
      ),
    );
  }

  reject(actorId: string, actorType: Actor, reason: string): void {
    this.recordDecision(Status.REJECTED, actorId, actorType, reason);
    this.props.documentRefs = [];
  }

  startActivation(): void {
    if (this.props.status !== Status.APPROVED_ACTIVATION_PENDING) {
      this.invalid(Status.ACTIVATION_IN_PROGRESS);
    }

    if (
      !this.props.activationExpiresAt ||
      this.props.activationExpiresAt.getTime() <= Date.now()
    ) {
      throw Error.ex(Reason.ACTIVATION_EXPIRED);
    }

    this.props.status = Status.ACTIVATION_IN_PROGRESS;
    this.touch();

    this.addEvent(
      new SellerApplicationActivationEvent(
        this.props.id,
        this.props.applicantUserId,
        'STARTED',
      ),
    );
  }

  retryActivation(): void {
    if (this.props.status !== Status.ACTIVATION_IN_PROGRESS) {
      this.invalid(Status.APPROVED_ACTIVATION_PENDING);
    }
    if (!this.props.activationExpiresAt || this.props.activationExpiresAt.getTime() <= Date.now()) {
      throw Error.ex(Reason.ACTIVATION_EXPIRED);
    }
    this.props.status = Status.APPROVED_ACTIVATION_PENDING;
    this.touch();
    this.addEvent(
      new SellerApplicationActivationEvent(
        this.props.id,
        this.props.applicantUserId,
        'RETRYABLE',
      ),
    );
  }

  completeActivation(): void {
    if (this.props.status !== Status.ACTIVATION_IN_PROGRESS) {
      this.invalid(Status.COMPLETED);
    }

    this.props.status = Status.COMPLETED;
    this.props.activatedAt = new Date();
    this.touch();

    this.addEvent(
      new SellerApplicationActivationEvent(
        this.props.id,
        this.props.applicantUserId,
        'COMPLETED',
      ),
    );
  }

  declineActivation(): void {
    if (this.props.status !== Status.APPROVED_ACTIVATION_PENDING) {
      this.invalid(Status.DECLINED);
    }

    this.props.status = Status.DECLINED;
    this.touch();

    this.addEvent(
      new SellerApplicationActivationEvent(
        this.props.id,
        this.props.applicantUserId,
        'DECLINED',
      ),
    );
  }

  expire(): void {
    if (
      ![
        Status.APPROVED_ACTIVATION_PENDING,
        Status.ACTIVATION_IN_PROGRESS,
      ].includes(this.props.status)
    ) {
      this.invalid(Status.EXPIRED);
    }

    if (this.props.activationExpiresAt && this.props.activationExpiresAt.getTime() > Date.now()) {
      throw Error.ex(Reason.INVALID_TRANSITION, 'not-expired-yet');
    }

    this.props.status = Status.EXPIRED;
    this.touch();

    this.addEvent(
      new SellerApplicationActivationEvent(
        this.props.id,
        this.props.applicantUserId,
        'EXPIRED',
      ),
    );
  }

  private recordDecision(
    status: Status,
    actorId: string,
    actorType: Actor,
    reason: string,
  ): void {
    this.ensureActor(actorId);

    const isRejectionAfterChanges =
      status === Status.REJECTED &&
      this.props.status === Status.CHANGES_REQUESTED;

    if (!REVIEWABLE.includes(this.props.status) && !isRejectionAfterChanges) {
      this.invalid(status);
    }

    if (!reason?.trim() || reason.trim().length > 1000) {
      throw Error.ex(Reason.REASON_REQUIRED);
    }

    this.props.status = status;
    this.props.decision = SellerApplicationDecision.create({
      actorId,
      actorType,
      reason: reason.trim(),
      decidedAt: new Date(),
    }).toPrimitives();
    this.touch();

    this.addEvent(
      new SellerApplicationDecisionRecordedEvent(
        this.props.id,
        status,
        actorId.trim(),
        actorType,
        reason.trim(),
      ),
    );
  }

  private ensureEditable(): void {
    if (!EDITABLE.includes(this.props.status)) {
      this.invalid(this.props.status);
    }
  }

  private ensureActor(id: string): void {
    if (!id?.trim()) {
      throw Error.ex(Reason.ACTOR_REQUIRED);
    }
  }

  private invalid(target: Status): never {
    throw Error.ex(
      Reason.INVALID_TRANSITION,
      this.props.status + ' -> ' + target,
    );
  }

  private touch(): void {
    this.props.updatedAt = new Date();
  }

  getId(): string {
    return this.props.id;
  }

  getApplicantUserId(): string {
    return this.props.applicantUserId;
  }

  getStatus(): Status {
    return this.props.status;
  }

  getProfile(): Record<string, unknown> {
    return SellerApplicationProfile.create(this.props.profile).toPrimitives();
  }

  getDocumentRefs(): SellerApplicationDocumentProps[] {
    return this.props.documentRefs.map((document) => ({
      ...document,
      uploadedAt: new Date(document.uploadedAt),
    }));
  }

  getDecision(): SellerApplicationDecisionProps | null {
    return this.props.decision
      ? {
          ...this.props.decision,
          decidedAt: new Date(this.props.decision.decidedAt),
        }
      : null;
  }

  toPrimitives(): SellerApplicationProps {
    return {
      ...this.props,
      profile: this.getProfile(),
      documentRefs: this.getDocumentRefs(),
      decision: this.getDecision(),
      activationExpiresAt: this.props.activationExpiresAt
        ? new Date(this.props.activationExpiresAt)
        : null,
      activatedAt: this.props.activatedAt
        ? new Date(this.props.activatedAt)
        : null,
      submittedAt: this.props.submittedAt
        ? new Date(this.props.submittedAt)
        : null,
      createdAt: new Date(this.props.createdAt),
      updatedAt: new Date(this.props.updatedAt),
    };
  }
}
