import { DomainException } from '../../../../../Shared/Exceptions/DomainException.js';

export enum MasterProductErrorReason {
    CREATOR_REQUIRED = 'creator-required',
    FORBIDDEN_CREATOR = 'forbidden-creator',
    INVALID_ID = 'invalid-id',
    IMMUTABLE_LIFECYCLE = 'immutable-lifecycle',
    EXPIRATION_NOT_REACHED = 'expiration-not-reached',
    ARCHIVED_CANNOT_DISCONTINUE = 'archived-cannot-discontinue',
    REQUIRES_ADMIN_REACTIVATION = 'requires-admin-reactivation',
    REQUIRED_FIELD = 'required-field',
    FIELD_TOO_LONG = 'field-too-long',
    DESCRIPTION_TOO_LONG = 'description-too-long',
    INVALID_EXPIRATION_DATE = 'invalid-expiration-date',
    INVALID_IDENTIFIER = 'invalid-identifier',
    DUPLICATE_IDENTIFIER = 'duplicate-identifier',
    INVALID_AGGREGATE_STOCK = 'invalid-aggregate-stock',
    STATUS_MANAGED_BY_INVENTORY = 'status-managed-by-inventory',
    INVALID_TAG = 'invalid-tag',
}

export class MasterProductException extends DomainException {
    readonly code = 'MASTER_PRODUCT_DOMAIN_ERROR';

    private constructor(reason: MasterProductErrorReason, detail?: string) {
        super(detail ? `MASTER_PRODUCT_${reason.replace(/-/g, '_').toUpperCase()}:${detail}`
            : `MASTER_PRODUCT_${reason.replace(/-/g, '_').toUpperCase()}`);
    }

    static ex(reason: MasterProductErrorReason, detail?: string): MasterProductException {
        return new MasterProductException(reason, detail);
    }
}
