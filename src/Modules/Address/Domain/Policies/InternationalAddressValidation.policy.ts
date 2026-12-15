import type { AddressValidationPolicy } from './AddressValidationPolicy.js';

/**
 * Conservative international baseline. A country-specific policy can replace this
 * baseline when the owner enables/configures that country through PCC.
 */
export class InternationalAddressValidationPolicy implements AddressValidationPolicy {
  readonly countryCode = '*';
  readonly policyVersion = 1;

  validate(): void {
    // Country-neutral structural validation is performed by Address value objects.
    // Country-specific requirements must be supplied by an explicit policy.
  }
}
