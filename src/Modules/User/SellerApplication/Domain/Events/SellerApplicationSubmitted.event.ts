export class SellerApplicationSubmittedEvent {
  readonly occurredAt = new Date();

  constructor(
    readonly applicationId: string,
    readonly applicantUserId: string,
    readonly revision: number,
  ) {}
}
