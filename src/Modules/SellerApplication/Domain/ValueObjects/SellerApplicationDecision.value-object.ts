import { SellerApplicationActorType } from '../Enums/SellerApplicationActorType.enum.js';
import {
  SellerApplicationException,
  SellerApplicationErrorReason,
} from '../Exceptions/SellerApplication.exception.js';

export interface SellerApplicationDecisionProps {
  actorId: string;
  actorType: SellerApplicationActorType;
  reason: string | null;
  decidedAt: Date;
}

export class SellerApplicationDecision {
  private constructor(
    private readonly props: SellerApplicationDecisionProps,
  ) {}

  static create(
    props: SellerApplicationDecisionProps,
  ): SellerApplicationDecision {
    const isInvalid =
      !props.actorId?.trim() ||
      !Object.values(SellerApplicationActorType).includes(props.actorType) ||
      !(props.decidedAt instanceof Date) ||
      Number.isNaN(props.decidedAt.getTime()) ||
      (props.reason !== null && props.reason.length > 1000);

    if (isInvalid) {
      throw SellerApplicationException.ex(
        SellerApplicationErrorReason.ACTOR_REQUIRED,
      );
    }

    return new SellerApplicationDecision({
      ...props,
      actorId: props.actorId.trim(),
      decidedAt: new Date(props.decidedAt),
    });
  }

  toPrimitives(): SellerApplicationDecisionProps {
    return {
      ...this.props,
      decidedAt: new Date(this.props.decidedAt),
    };
  }
}
