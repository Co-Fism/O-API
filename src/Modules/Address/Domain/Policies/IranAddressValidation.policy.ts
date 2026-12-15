import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';

/** Iranian domestic address rules. Postal code is optional, but strict when supplied. */
export class IranAddressValidationPolicy implements AddressValidationPolicy {
  readonly countryCode = 'IR';
  readonly policyVersion = 1;

  normalizePhone(value: string): string {
    const normalized = value
      .replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
      .replace(/[٠-٩]/gu, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
      .trim()
      .replace(/[\\s()-]/gu, '');
    if (/^09[0-9]{9}$/.test(normalized)) return `+98${normalized.slice(1)}`;
    if (/^(?:\\+98|0098|98)9[0-9]{9}$/.test(normalized)) {
      const digits = normalized.startsWith('+') ? normalized.slice(1)
        : normalized.startsWith('00') ? normalized.slice(2) : normalized;
      return `+${digits}`;
    }
    if (/^\\+[1-9][0-9]{7,14}$/.test(normalized)) return normalized;
    throw new InvalidAddressValueException('phone', 'must be an E.164 number or an Iranian mobile number');
  }

  validate(input: Parameters<AddressValidationPolicy['validate']>[0]): void {
    if (input.location.getCountryCode() !== this.countryCode) {
      throw new InvalidAddressValueException('countryCode', 'Iran policy can only validate IR addresses');
    }
    const postalCode = input.postalCode?.getValue();
    if (postalCode !== undefined && !/^\d{10}$/.test(postalCode)) {
      throw new InvalidAddressValueException('postalCode', 'Iranian postal codes must contain exactly 10 digits');
    }
  }
}
