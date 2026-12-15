import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';

/** Iranian domestic address rules. Postal code is optional, but strict when supplied. */
export class IranAddressValidationPolicy implements AddressValidationPolicy {
  readonly countryCode = 'IR';
  readonly policyVersion = 1;

  validate(input: Parameters<AddressValidationPolicy['validate']>[0]): void {
    if (input.location.getCountryCode() !== this.countryCode) {
      throw new InvalidAddressValueException('countryCode', 'Iran policy can only validate IR addresses');
    }
    const postalCode = input.postalCode?.getValue();
    if (postalCode !== undefined && !/^\\d{10}$/.test(postalCode)) {
      throw new InvalidAddressValueException('postalCode', 'Iranian postal codes must contain exactly 10 digits');
    }
  }
}
