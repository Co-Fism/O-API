import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

/** ISO 3166-1 alpha-2 country identifier. The Address domain does not assume a default country. */
export class CountryCode {
    private constructor(private readonly value: string) {}

    static create(value: string): CountryCode {
        const normalized = typeof value === 'string' ? value.trim().toUpperCase() : '';
        if (!normalized || !/^[A-Z]{2}$/.test(normalized)) {
            throw new InvalidAddressValueException('countryCode', 'expected an ISO alpha-2 code');
        }
        return new CountryCode(normalized);
    }

    getValue(): string { return this.value; }
    equals(other: CountryCode): boolean { return this.value === other.value; }
}
