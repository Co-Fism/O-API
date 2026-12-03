import { DomainException } from '../../../../../Shared/Exceptions/DomainException.js';

export enum SellerApplicationErrorReason {
  INVALID_ID = 'invalid-id',
  APPLICANT_REQUIRED = 'applicant-required',
  INVALID_STATUS = 'invalid-status',
  INVALID_TRANSITION = 'invalid-transition',
  PROFILE_REQUIRED = 'profile-required',
  INVALID_PROFILE = 'invalid-profile',
  FIELD_TOO_LONG = 'field-too-long',
  ACTOR_REQUIRED = 'actor-required',
  REASON_REQUIRED = 'reason-required',
  DOCUMENT_INVALID = 'document-invalid',
  DOCUMENT_REQUIRED = 'document-required',
  DOCUMENT_LIMIT_EXCEEDED = 'document-limit-exceeded',
  DOCUMENT_NOT_FOUND = 'document-not-found',
  CONTACT_PROOF_REQUIRED = 'contact-proof-required',
  ACTIVATION_EXPIRED = 'activation-expired',
  INVALID_REVISION = 'invalid-revision',
}

export class SellerApplicationException extends DomainException {
  readonly code = 'SELLER_APPLICATION_DOMAIN_ERROR';

  private constructor(
    reason: SellerApplicationErrorReason,
    detail?: string,
  ) {
    const code = reason.replace(/-/g, '_').toUpperCase();
    const message = detail
      ? `SELLER_APPLICATION_${code}:${detail}`
      : `SELLER_APPLICATION_${code}`;

    super(message);
  }

  static ex(
    reason: SellerApplicationErrorReason,
    detail?: string,
  ): SellerApplicationException {
    return new SellerApplicationException(reason, detail);
  }
}
