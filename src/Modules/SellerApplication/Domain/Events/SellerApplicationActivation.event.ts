export class SellerApplicationActivationEvent {
  readonly occurredAt = new Date();

  constructor(
    readonly applicationId: string,
    readonly applicantUserId: string,
    readonly action: 'STARTED' | 'COMPLETED' | 'DECLINED' | 'EXPIRED' | 'RETRYABLE',
  ) {}
}
