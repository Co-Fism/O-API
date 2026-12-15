import { CountryCode } from '../ValueObjects/CountryCode.vo.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';
import { IranAddressValidationPolicy } from './IranAddressValidation.policy.js';
import { InternationalAddressValidationPolicy } from './InternationalAddressValidation.policy.js';
import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

/**
 * Runtime policy registry. PCC integration must authenticate/authorize owner changes
 * before registering a country-specific policy; the Address domain never imports PCC.
 */
export class AddressCountryPolicyRegistry {
  private readonly policies = new Map<string, AddressValidationPolicy>();
  private readonly international = new InternationalAddressValidationPolicy();

  constructor(policies: readonly AddressValidationPolicy[] = [new IranAddressValidationPolicy()]) {
    for (const policy of policies) this.register(policy);
  }

  getDefaultCountryCode(): string {
    return 'IR';
  }

  resolve(countryCode: string): AddressValidationPolicy {
    const normalized = CountryCode.create(countryCode).getValue();
    return this.policies.get(normalized) ?? this.international;
  }

  register(policy: AddressValidationPolicy): void {
    if (!policy || typeof policy.countryCode !== 'string' ||
        !Number.isSafeInteger(policy.policyVersion) || policy.policyVersion < 1 ||
        policy.countryCode === '*') {
      throw new InvalidAddressValueException('countryPolicy', 'contains invalid policy metadata');
    }
    const countryCode = CountryCode.create(policy.countryCode).getValue();
    this.policies.set(countryCode, policy);
  }

  listRegisteredCountryCodes(): string[] {
    return [...this.policies.keys()].sort();
  }
}
