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

export type AddressCountryPolicyEventObserver =
  (event: AddressCountryPolicyRegistryEvent) => void | Promise<void>;

/**
 * In-memory runtime index. Policy source and durable owner authorization are
 * deliberately outside this class; the future PCC adapter can compose here.
 *
 * Runtime mutations await the single lifecycle observer before reporting
 * success. The previous in-memory state is restored when durable observation
 * fails, so callers cannot mistake an unaudited mutation for a successful one.
 */
export class AddressCountryPolicyRegistry {
  private readonly policies = new Map<string, AddressValidationPolicy>();
  private readonly listeners = new Set<AddressCountryPolicyEventObserver>();
  private defaultCountryCode: string;
  private mutationTail: Promise<void> = Promise.resolve();

  constructor(
    policies: readonly AddressValidationPolicy[],
    defaultCountryCode = 'IR',
  ) {
    this.defaultCountryCode = CountryCode.create(defaultCountryCode).getValue();
    for (const policy of policies) this.install(policy);
    if (!this.policies.has(this.defaultCountryCode)) {
      throw new InvalidAddressValueException('defaultCountryCode', 'must have an enabled country policy');
    }
  }

  onPolicyEvent(listener: AddressCountryPolicyEventObserver): () => void {
    if (typeof listener !== 'function') throw new TypeError('ADDRESS_POLICY_EVENT_OBSERVER_REQUIRED');
    if (this.listeners.size > 0) {
      throw new Error('ADDRESS_POLICY_LIFECYCLE_REQUIRES_SINGLE_DURABLE_OBSERVER');
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private runExclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(work, work);
    this.mutationTail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async publish(event: Omit<AddressCountryPolicyRegistryEvent, 'occurredAt' | 'defaultCountryCode'>): Promise<void> {
    if (this.listeners.size !== 1) {
      throw new Error('ADDRESS_POLICY_LIFECYCLE_OBSERVER_UNAVAILABLE');
    }
    const immutable: AddressCountryPolicyRegistryEvent = Object.freeze({
      ...event,
      defaultCountryCode: this.defaultCountryCode,
      occurredAt: new Date().toISOString(),
    });
    for (const listener of this.listeners) await listener(immutable);
  }

  getDefaultCountryCode(): string {
    return this.defaultCountryCode;
  }

  async setDefaultCountryCode(countryCode: string): Promise<void> {
    return this.runExclusive(async () => {
      const normalized = CountryCode.create(countryCode).getValue();
      const policy = this.policies.get(normalized);
      if (!policy) {
        throw new InvalidAddressValueException('defaultCountryCode', 'must have an enabled country policy');
      }
      const previous = this.defaultCountryCode;
      if (previous === normalized) return;
      this.defaultCountryCode = normalized;
      try {
        await this.publish({ type: 'DEFAULT_COUNTRY_CHANGED', countryCode: normalized, policyVersion: policy.policyVersion });
      } catch (error) {
        this.defaultCountryCode = previous;
        throw error;
      }
    });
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

  async registerConfiguration(config: CountryAddressPolicyConfiguration): Promise<void> {
    if (!config.fields) {
      throw new InvalidAddressValueException('fields', 'registered country policies must define JSON field validation rules');
    }
    await this.register(new ConfiguredCountryAddressValidationPolicy(config));
  }

  private install(policy: AddressValidationPolicy): { countryCode: string; previous?: AddressValidationPolicy } {
    if (!policy || typeof policy.countryCode !== 'string' ||
        !Number.isSafeInteger(policy.policyVersion) || policy.policyVersion < 1 ||
        typeof policy.validate !== 'function' || typeof policy.normalizePhone !== 'function' || policy.countryCode === '*') {
      throw new InvalidAddressValueException('countryPolicy', 'contains invalid policy metadata');
    }
    const countryCode = CountryCode.create(policy.countryCode).getValue();
    const previous = this.policies.get(countryCode);
    if (previous && policy.policyVersion <= previous.policyVersion) {
      throw new InvalidAddressValueException('policyVersion', 'must increase when a country policy is replaced');
    }
    this.policies.set(countryCode, policy);
    return { countryCode, ...(previous ? { previous } : {}) };
  }

  async register(policy: AddressValidationPolicy): Promise<void> {
    return this.runExclusive(async () => {
      const installed = this.install(policy);
      try {
        await this.publish({
          type: 'POLICY_REGISTERED',
          countryCode: installed.countryCode,
          policyVersion: policy.policyVersion,
        });
      } catch (error) {
        if (installed.previous) this.policies.set(installed.countryCode, installed.previous);
        else this.policies.delete(installed.countryCode);
        throw error;
      }
    });
  }

  async disableCountryPolicy(countryCode: string, expectedPolicyVersion: number): Promise<void> {
    return this.runExclusive(async () => {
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
      try {
        await this.publish({ type: 'POLICY_DISABLED', countryCode: normalized, policyVersion: existing.policyVersion });
      } catch (error) {
        this.policies.set(normalized, existing);
        throw error;
      }
    });
  }

  listRegisteredCountryCodes(): string[] {
    return [...this.policies.keys()].sort();
  }
}
