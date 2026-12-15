import { CountryCode } from '../ValueObjects/CountryCode.vo.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';
import { ConfiguredCountryAddressValidationPolicy } from './ConfiguredCountryAddressValidation.policy.js';
import type { CountryAddressPolicyConfiguration } from './ConfiguredCountryAddressValidation.policy.js';
import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

export interface AddressCountryPolicyRegistryEvent {
  readonly type: 'POLICY_REGISTERED' | 'DEFAULT_COUNTRY_CHANGED' | 'POLICY_DISABLED';
  readonly countryCode: string;
  readonly policyVersion: number;
  readonly defaultCountryCode: string;
  readonly occurredAt: string;
}

/**
 * In-memory runtime index. Policy source and durable owner authorization are
 * deliberately outside this class; the future PCC adapter can compose here.
 */
export class AddressCountryPolicyRegistry {
  private readonly policies = new Map<string, AddressValidationPolicy>();
  private readonly listeners = new Set<(event: AddressCountryPolicyRegistryEvent) => void>();
  private defaultCountryCode: string;

  constructor(
    policies: readonly AddressValidationPolicy[],
    defaultCountryCode = 'IR',
  ) {
    this.defaultCountryCode = CountryCode.create(defaultCountryCode).getValue();
    for (const policy of policies) this.register(policy);
    if (!this.policies.has(this.defaultCountryCode)) {
      throw new InvalidAddressValueException('defaultCountryCode', 'must have an enabled country policy');
    }
  }

  onPolicyEvent(listener: (event: AddressCountryPolicyRegistryEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private publish(event: Omit<AddressCountryPolicyRegistryEvent, 'occurredAt' | 'defaultCountryCode'>): void {
    const immutable: AddressCountryPolicyRegistryEvent = Object.freeze({
      ...event,
      defaultCountryCode: this.defaultCountryCode,
      occurredAt: new Date().toISOString(),
    });
    for (const listener of this.listeners) listener(immutable);
  }

  getDefaultCountryCode(): string {
    return this.defaultCountryCode;
  }

  setDefaultCountryCode(countryCode: string): void {
    const normalized = CountryCode.create(countryCode).getValue();
    const policy = this.policies.get(normalized);
    if (!policy) {
      throw new InvalidAddressValueException('defaultCountryCode', 'must have an enabled country policy');
    }
    const previous = this.defaultCountryCode;
    this.defaultCountryCode = normalized;
    if (previous !== normalized) {
      this.publish({ type: 'DEFAULT_COUNTRY_CHANGED', countryCode: normalized, policyVersion: policy.policyVersion });
    }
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
    if (!config.fields) {
      throw new InvalidAddressValueException('fields', 'registered country policies must define JSON field validation rules');
    }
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
    this.publish({ type: 'POLICY_REGISTERED', countryCode, policyVersion: policy.policyVersion });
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
    this.publish({ type: 'POLICY_DISABLED', countryCode: normalized, policyVersion: existing.policyVersion });
  }

  listRegisteredCountryCodes(): string[] {
    return [...this.policies.keys()].sort();
  }
}
