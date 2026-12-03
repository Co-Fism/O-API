import {
  InboxConsumerPolicySchema,
  LEGACY_PERMANENT_INBOX_POLICY,
  type InboxConsumerPolicy,
} from '../Contracts/InboxConsumerPolicy.js';

export class InboxConsumerPolicyRegistry {
  private readonly policies = new Map<string, InboxConsumerPolicy>();

  register(consumerName: string, policy: InboxConsumerPolicy): void {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(consumerName)) {
      throw new TypeError('consumerName must be a stable 3-128 character identifier.');
    }
    const parsed = InboxConsumerPolicySchema.parse(policy);
    if (this.policies.has(consumerName)) {
      throw new Error('INBOX_CONSUMER_POLICY_ALREADY_REGISTERED');
    }
    this.policies.set(consumerName, Object.freeze(parsed));
  }

  resolve(consumerName: string): InboxConsumerPolicy {
    return this.policies.get(consumerName) ?? LEGACY_PERMANENT_INBOX_POLICY;
  }

  has(consumerName: string): boolean {
    return this.policies.has(consumerName);
  }
}
