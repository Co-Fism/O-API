import { SellerApplicationStatus } from '../Enums/SellerApplicationStatus.enum.js';
import { SellerApplicationActorType } from '../Enums/SellerApplicationActorType.enum.js';

export class SellerApplicationDecisionRecordedEvent {
  readonly occurredAt = new Date();

  constructor(
    readonly applicationId: string,
    readonly status: SellerApplicationStatus,
    readonly actorId: string,
    readonly actorType: SellerApplicationActorType,
    readonly reason: string | null,
  ) {}
}
