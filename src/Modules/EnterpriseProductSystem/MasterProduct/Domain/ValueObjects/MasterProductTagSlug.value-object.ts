import { MasterProductException, MasterProductErrorReason } from '../Exceptions/MasterProduct.exception.js';

export class MasterProductTagSlug {
    private constructor(public readonly value: string) { Object.freeze(this); }

    static create(input: string): MasterProductTagSlug {
        const value = input.trim().normalize('NFKC').toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
        if (!value || value.length > 96) {
            throw MasterProductException.ex(MasterProductErrorReason.INVALID_TAG, 'slug');
        }
        return new MasterProductTagSlug(value);
    }

    equals(other: MasterProductTagSlug): boolean {
        return this.value === other.value;
    }

    toString(): string {
        return this.value;
    }
}
