import { CountryCode } from '../ValueObjects/CountryCode.vo.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';
import { IranAddressValidationPolicy } from './IranAddressValidation.policy.js';
import { ConfiguredCountryAddressValidationPolicy } from './ConfiguredCountryAddressValidation.policy.js';
import type { CountryAddressPolicyConfiguration } from './ConfiguredCountryAddressValidation.policy.js';
import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

/**
 * Runtime policy registry. Only Iran is enabled by default. PCC integration must
 * authenticate/authorize owner changes and persist policy configuration before
 * registering another country; Address itself has no PCC dependency.
 */
export class AddressCountryPolicyRegistry {
  private readonly policies = new Map<string, AddressValidationPolicy>();
  private defaultCountryCode: string;

  constructor(
    policies: readonly AddressValidationPolicy[] = [new IranAddressValidationPolicy()],
    defaultCountryCode = 'IR',
  ) {
    for (const policy of policies) this.register(policy);
    this.defaultCountryCode = CountryCode.create(defaultCountryCode).getValue();
    if (!this.policies.has(this.defaultCountryCode)) {
      throw new InvalidAddressValueException('defaultCountryCode', 'must have an enabled country policy');
    }
  }

  getDefaultCountryCode(): string {
    return this.defaultCountryCode;
  }

  setDefaultCountryCode(countryCode: string): void {
    const normalized = CountryCode.create(countryCode).getValue();
    if (!this.policies.has(normalized)) {
      throw new InvalidAddressValueException('defaultCountryCode', 'must have an enabled country policy');
    }
    this.defaultCountryCode = normalized;
  }

  resolve(countryCode: string): AddressValidationPolicy {
    const normalized = CountryCode.create(countryCode).getValue();
    const policy = this.policies.get(normalized);
    if (!policy) {
      throw new InvalidAddressValueException('countryCode', 'address policy is not enabled for this country');
    }
    return policy;
  }

  getConfiguration(countryCode: string): CountryAddressPolicyConfiguration | null {
    const policy = this.resolve(countryCode);
    return policy instanceof ConfiguredCountryAddressValidationPolicy
      ? policy.getConfiguration()
      : null;
  }

  registerConfiguration(config: CountryAddressPolicyConfiguration): void {
    this.register(new ConfiguredCountryAddressValidationPolicy(config));
  }

  register(policy: AddressValidationPolicy): void {
    if (!policy || typeof policy.countryCode !== 'string' ||
        !Number.isSafeInteger(policy.policyVersion) || policy.policyVersion < 1 ||
        typeof policy.validate !== 'function' || typeof policy.normalizePhone !== 'function' || policy.countryCode === '*') {
      throw new InvalidAddressValueException('countryPolicy', 'contains invalid policy metadata');
    }
    const countryCode = CountryCode.create(policy.countryCode).getValue();
    const existing = this.policies.get(countryCode);
    if (existing && policy.policyVersion <= existing.policyVersion) {
      throw new InvalidAddressValueException('policyVersion', 'must increase when a country policy is replaced');
    }
    this.policies.set(countryCode, policy);
  }

  disableCountryPolicy(countryCode: string, expectedPolicyVersion: number): void {
    const normalized = CountryCode.create(countryCode).getValue();
    if (normalized === this.defaultCountryCode) {
      throw new InvalidAddressValueException('countryCode', 'the active default country policy cannot be disabled');
    }
    const existing = this.policies.get(normalized);
    if (!existing) {
      throw new InvalidAddressValueException('countryCode', 'no enabled policy exists for this country');
    }
    if (!Number.isSafeInteger(expectedPolicyVersion) || existing.policyVersion !== expectedPolicyVersion) {
      throw new InvalidAddressValueException('policyVersion', 'does not match the currently enabled country policy');
    }
    this.policies.delete(normalized);
  }

  listRegisteredCountryCodes(): string[] {
    return [...this.policies.keys()].sort();
  }
}
