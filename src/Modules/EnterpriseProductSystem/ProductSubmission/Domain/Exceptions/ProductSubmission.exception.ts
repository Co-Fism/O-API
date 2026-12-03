import { DomainException } from '../../../../../Shared/Exceptions/DomainException.js';

export enum ProductSubmissionErrorReason {
    INVALID_ID = 'invalid-id',
    SELLER_REQUIRED = 'seller-required',
    SUBMITTER_REQUIRED = 'submitter-required',
    TITLE_REQUIRED = 'title-required',
    FIELD_TOO_LONG = 'field-too-long',
    INVALID_IDENTIFIERS = 'invalid-identifiers',
    INVALID_IMAGES = 'invalid-images',
    INVALID_REVISION = 'invalid-revision',
    MASTER_PRODUCT_REQUIRED_FOR_UPDATE = 'master-product-required-for-update',
    INVALID_TRANSITION = 'invalid-transition',
    ACTOR_REQUIRED = 'actor-required',
    REASON_REQUIRED = 'reason-required',
}

export class ProductSubmissionException extends DomainException {
    readonly code = 'PRODUCT_SUBMISSION_DOMAIN_ERROR';

    private constructor(reason: ProductSubmissionErrorReason, detail?: string) {
        super(detail
            ? `PRODUCT_SUBMISSION_${reason.replace(/-/g, '_').toUpperCase()}:${detail}`
            : `PRODUCT_SUBMISSION_${reason.replace(/-/g, '_').toUpperCase()}`);
    }

    static ex(reason: ProductSubmissionErrorReason, detail?: string): ProductSubmissionException {
        return new ProductSubmissionException(reason, detail);
    }
}
