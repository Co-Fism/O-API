import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import { CountryCode } from './CountryCode.vo.js';

/**
 * Country-associated postal code syntax only.
 * Country-specific requirements (including Iran's 10-digit rule) belong to policies.
 */
export class CountryPostalCode {
    private constructor(
        private readonly value: string,
        private readonly countryCode: CountryCode,
    ) {}

    static create(countryCode: CountryCode | string, value: string): CountryPostalCode {
        const country = typeof countryCode === 'string' ? CountryCode.create(countryCode) : countryCode;
        const normalized = value?.normalize('NFC').trim() ?? '';
        if (!normalized || normalized.length > 128 || /[\u0000-\u001F\u007F]/u.test(normalized)) {
            throw new InvalidAddressValueException(
                'postalCode',
                'must contain 1-128 printable characters; country-specific syntax is enforced by the active JSON policy',
            );
        }
        return new CountryPostalCode(normalized, country);
    }

    getValue(): string { return this.value; }
    getCountryCode(): string { return this.countryCode.getValue(); }
}
