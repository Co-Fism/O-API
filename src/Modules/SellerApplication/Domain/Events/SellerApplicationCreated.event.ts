export class SellerApplicationCreatedEvent {
  readonly occurredAt = new Date();

  constructor(
    readonly applicationId: string,
    readonly applicantUserId: string,
  ) {}
}
