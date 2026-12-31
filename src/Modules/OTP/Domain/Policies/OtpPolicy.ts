import { invariant } from '../Exceptions/OtpDomainError.js';
import type { OtpPolicySnapshot } from '../OtpDomainTypes.js';

function normalizeCatalog<T extends string>(values: readonly T[], label: string, allowEmpty = false): readonly T[] {
  invariant(Array.isArray(values) && values.every(value => typeof value === 'string'), 'POLICY_INVALID', `${label} must be a string array.`);
  const normalized = values.map(value => value.trim() as T);
  invariant((allowEmpty || normalized.length > 0) && normalized.every(value => value.length > 0 && value.length <= 128), 'POLICY_INVALID', `${label} contains an invalid entry.`);
  invariant(new Set(normalized).size === normalized.length, 'POLICY_INVALID', `${label} contains duplicate entries.`);
  return Object.freeze(normalized);
}

/** Immutable, validated policy snapshot and authorization guard. */
export class OtpPolicy {
  private constructor(private readonly snapshot: OtpPolicySnapshot) {}

  public static create(snapshot: OtpPolicySnapshot): OtpPolicy {
    invariant(typeof snapshot.enabled === 'boolean', 'POLICY_INVALID', 'Policy enabled flag must be boolean.');
    invariant(typeof snapshot.version === 'string', 'POLICY_INVALID', 'Policy version must be a string.');
    const version = snapshot.version.trim();
    invariant(version.length > 0 && version.length <= 128, 'POLICY_INVALID', 'Policy version is required.');
    invariant(Number.isSafeInteger(snapshot.maxTtlSeconds) && snapshot.maxTtlSeconds > 0, 'POLICY_INVALID', 'Maximum TTL must be a positive integer.');
    invariant(Number.isSafeInteger(snapshot.minTtlSeconds) && snapshot.minTtlSeconds > 0, 'POLICY_INVALID', 'Minimum TTL must be a positive integer.');
    invariant(snapshot.minTtlSeconds <= snapshot.maxTtlSeconds, 'POLICY_INVALID', 'Minimum TTL exceeds maximum TTL.');
    invariant(Number.isSafeInteger(snapshot.maxAttempts) && snapshot.maxAttempts > 0, 'POLICY_INVALID', 'Maximum attempts must be a positive integer.');
    invariant(Number.isSafeInteger(snapshot.resendCooldownSeconds) && snapshot.resendCooldownSeconds >= 0, 'POLICY_INVALID', 'Resend cooldown is invalid.');
    invariant(Number.isSafeInteger(snapshot.receiptTtlSeconds) && snapshot.receiptTtlSeconds > 0, 'POLICY_INVALID', 'Receipt TTL must be positive.');
    invariant(Number.isSafeInteger(snapshot.maxConcurrentTransactionsPerFlow) && snapshot.maxConcurrentTransactionsPerFlow > 0, 'POLICY_INVALID', 'Concurrency limit must be positive.');
    invariant(Array.isArray(snapshot.allowedChannels)
      && snapshot.allowedChannels.every(value => value === 'email' || value === 'sms'),
    'POLICY_INVALID', 'Allowed channel catalog contains an unsupported channel.');
    invariant(Array.isArray(snapshot.allowedAssurance)
      && snapshot.allowedAssurance.every(value => value === 'standard' || value === 'elevated' || value === 'high'),
    'POLICY_INVALID', 'Allowed assurance catalog contains an unsupported level.');

    return new OtpPolicy(Object.freeze({
      ...snapshot,
      version,
      allowedConsumers: normalizeCatalog(snapshot.allowedConsumers, 'Allowed consumers'),
      allowedPurposes: normalizeCatalog(snapshot.allowedPurposes, 'Allowed purposes'),
      allowedChannels: normalizeCatalog(snapshot.allowedChannels, 'Allowed channels'),
      allowedAssertionKinds: normalizeCatalog(snapshot.allowedAssertionKinds, 'Allowed assertion kinds', true),
      allowedAssurance: normalizeCatalog(snapshot.allowedAssurance, 'Allowed assurance levels'),
    }));
  }

  public assertCanIssue(input: {
    consumerId: string;
    purpose: string;
    channel: OtpPolicySnapshot['allowedChannels'][number];
    assurance: OtpPolicySnapshot['allowedAssurance'][number];
    assertionKind?: string;
  }): void {
    invariant(this.snapshot.enabled, 'POLICY_DISABLED', 'OTP issuance is disabled by policy.');
    invariant(this.snapshot.allowedConsumers.includes(input.consumerId), 'CONSUMER_NOT_ALLOWED', 'Consumer is not allowed.');
    invariant(this.snapshot.allowedPurposes.includes(input.purpose), 'PURPOSE_NOT_ALLOWED', 'Purpose is not allowed.');
    invariant(this.snapshot.allowedChannels.includes(input.channel), 'CHANNEL_NOT_ALLOWED', 'Channel is not allowed.');
    invariant(this.snapshot.allowedAssurance.includes(input.assurance), 'ASSURANCE_NOT_ALLOWED', 'Assurance level is not allowed.');
    if (input.assertionKind !== undefined) {
      invariant(this.snapshot.allowedAssertionKinds.includes(input.assertionKind), 'ASSERTION_NOT_ALLOWED', 'Assertion kind is not allowed.');
    }
  }

  public get maxTtlSeconds(): number { return this.snapshot.maxTtlSeconds; }
  public get minTtlSeconds(): number { return this.snapshot.minTtlSeconds; }
  public get maxAttempts(): number { return this.snapshot.maxAttempts; }
  public get resendCooldownSeconds(): number { return this.snapshot.resendCooldownSeconds; }
  public get receiptTtlSeconds(): number { return this.snapshot.receiptTtlSeconds; }
  public get maxConcurrentTransactionsPerFlow(): number { return this.snapshot.maxConcurrentTransactionsPerFlow; }
  public get version(): string { return this.snapshot.version; }
}
