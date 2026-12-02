import { MasterProductIdentifierType } from '../Enums/MasterProductIdentifierType.enum.js';
import { MasterProductException, MasterProductErrorReason } from '../Exceptions/MasterProduct.exception.js';

export class MasterProductIdentifier {
    private constructor(
        public readonly type: MasterProductIdentifierType,
        public readonly value: string,
        public readonly issuer: string | null,
    ) { Object.freeze(this); }

    static create(type: MasterProductIdentifierType, value: string, issuer?: string | null): MasterProductIdentifier {
        const normalizedValue = value?.trim();
        if (!Object.values(MasterProductIdentifierType).includes(type) || !normalizedValue || normalizedValue.length > 128) {
            throw MasterProductException.ex(MasterProductErrorReason.INVALID_IDENTIFIER);
        }
        return new MasterProductIdentifier(type, normalizedValue, issuer?.trim() || null);
    }

    equals(other: MasterProductIdentifier): boolean {
        return this.type === other.type
            && this.value.toUpperCase() === other.value.toUpperCase()
            && this.issuer === other.issuer;
    }

    get uniquenessKey(): string {
        return `${this.type}:${this.value.toUpperCase()}`;
    }

    toPrimitives(): { type: MasterProductIdentifierType; value: string; issuer: string | null } {
        return { type: this.type, value: this.value, issuer: this.issuer };
    }
}
