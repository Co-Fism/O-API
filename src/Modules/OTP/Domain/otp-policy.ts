import { invariant } from './Exceptions/otp-domain.error.js';
import type { OtpPolicySnapshot } from './otp-domain.types.js';

/** Immutable, validated policy snapshot and authorization guard. */
export class OtpPolicy {
  private constructor(private readonly snapshot: OtpPolicySnapshot) {}

  public static create(snapshot: OtpPolicySnapshot): OtpPolicy {
    invariant(snapshot.version.trim().length > 0, 'POLICY_INVALID', 'Policy version is required.');
    invariant(Number.isInteger(snapshot.maxTtlSeconds) && snapshot.maxTtlSeconds > 0, 'POLICY_INVALID', 'Maximum TTL must be a positive integer.');
    invariant(Number.isInteger(snapshot.minTtlSeconds) && snapshot.minTtlSeconds > 0, 'POLICY_INVALID', 'Minimum TTL must be a positive integer.');
    invariant(snapshot.minTtlSeconds <= snapshot.maxTtlSeconds, 'POLICY_INVALID', 'Minimum TTL exceeds maximum TTL.');
    invariant(Number.isInteger(snapshot.maxAttempts) && snapshot.maxAttempts > 0, 'POLICY_INVALID', 'Maximum attempts must be a positive integer.');
    invariant(Number.isInteger(snapshot.resendCooldownSeconds) && snapshot.resendCooldownSeconds >= 0, 'POLICY_INVALID', 'Resend cooldown is invalid.');
    invariant(Number.isInteger(snapshot.receiptTtlSeconds) && snapshot.receiptTtlSeconds > 0, 'POLICY_INVALID', 'Receipt TTL must be positive.');
    invariant(Number.isInteger(snapshot.maxConcurrentTransactionsPerFlow) && snapshot.maxConcurrentTransactionsPerFlow > 0, 'POLICY_INVALID', 'Concurrency limit must be positive.');
    invariant(snapshot.allowedConsumers.length > 0, 'POLICY_INVALID', 'At least one consumer must be registered.');
    invariant(snapshot.allowedPurposes.length > 0, 'POLICY_INVALID', 'At least one purpose must be registered.');
    invariant(snapshot.allowedChannels.length > 0, 'POLICY_INVALID', 'At least one channel must be registered.');
    invariant(snapshot.allowedAssurance.length > 0, 'POLICY_INVALID', 'At least one assurance level must be registered.');
    return new OtpPolicy(Object.freeze({
      ...snapshot,
      allowedConsumers: Object.freeze([...snapshot.allowedConsumers]),
      allowedPurposes: Object.freeze([...snapshot.allowedPurposes]),
      allowedChannels: Object.freeze([...snapshot.allowedChannels]),
      allowedAssertionKinds: Object.freeze([...snapshot.allowedAssertionKinds]),
      allowedAssurance: Object.freeze([...snapshot.allowedAssurance]),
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
