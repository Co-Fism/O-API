import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import { CountryCode } from './CountryCode.vo.js';

const toAsciiDigits = (value: string): string => value
    .replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/gu, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));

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
        const normalized = toAsciiDigits(value?.trim() ?? '').replace(/\s+/gu, ' ');
        const valid = country.getValue() === 'IR'
            ? /^\d{10}$/.test(normalized)
            : /^[A-Z0-9][A-Z0-9 -]{0,14}$/i.test(normalized);

        if (!valid) {
            throw new InvalidAddressValueException(
                'postalCode',
                'postal code must contain 1-15 letters, digits, spaces, or hyphens',
            );
        }
        return new CountryPostalCode(normalized.toUpperCase(), country);
    }

    getValue(): string { return this.value; }
    getCountryCode(): string { return this.countryCode.getValue(); }
}
