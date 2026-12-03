import {
  InboxConsumerPolicySchema,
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
    this.policies.set(consumerName, Object.freeze({ ...parsed, retention: Object.freeze(parsed.retention) }));
  }

  resolve(consumerName: string): InboxConsumerPolicy {
    const policy = this.policies.get(consumerName);
    if (!policy) throw new Error('INBOX_CONSUMER_POLICY_NOT_REGISTERED');
    return policy;
  }

  has(consumerName: string): boolean {
    return this.policies.has(consumerName);
  }
}
