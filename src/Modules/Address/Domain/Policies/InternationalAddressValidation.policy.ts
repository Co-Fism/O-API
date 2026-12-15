import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import { CountryCode } from '../ValueObjects/CountryCode.vo.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';

/**
 * Conservative international policy for one explicitly enabled country.
 * Country-specific policy configuration is supplied by the outer PCC adapter.
 */
export class InternationalAddressValidationPolicy implements AddressValidationPolicy {
  readonly countryCode: string;

  constructor(countryCode: string, readonly policyVersion = 1) {
    this.countryCode = CountryCode.create(countryCode).getValue();
    if (!Number.isSafeInteger(policyVersion) || policyVersion < 1) {
      throw new InvalidAddressValueException('policyVersion', 'must be a positive integer');
    }
  }

  normalizePhone(value: string): string {
    const normalized = value.trim().replace(/[\\s()-]/gu, '');
    if (!/^\\+[1-9][0-9]{7,14}$/.test(normalized)) {
      throw new InvalidAddressValueException('phone', 'must be a valid E.164 number for this country policy');
    }
    return normalized;
  }

  validate(input: Parameters<AddressValidationPolicy['validate']>[0]): void {
    if (input.location.getCountryCode() !== this.countryCode) {
      throw new InvalidAddressValueException('countryCode', 'does not match the configured country policy');
    }
  }
}
