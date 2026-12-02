import { SellerApplicationActorType } from '../Enums/SellerApplicationActorType.enum.js';
import { SellerApplicationException, SellerApplicationErrorReason } from '../Exceptions/SellerApplication.exception.js';
export interface SellerApplicationDecisionProps { actorId:string; actorType:SellerApplicationActorType; reason:string|null; decidedAt:Date }
export class SellerApplicationDecision {
 private constructor(private readonly props:SellerApplicationDecisionProps){}
 static create(p:SellerApplicationDecisionProps):SellerApplicationDecision {
  if(!p.actorId?.trim()||!Object.values(SellerApplicationActorType).includes(p.actorType)||!(p.decidedAt instanceof Date)||Number.isNaN(p.decidedAt.getTime())||(p.reason!==null&&p.reason.length>1000)) throw SellerApplicationException.ex(SellerApplicationErrorReason.ACTOR_REQUIRED);
  return new SellerApplicationDecision({...p,actorId:p.actorId.trim(),decidedAt:new Date(p.decidedAt)});
 }
 toPrimitives():SellerApplicationDecisionProps{return {...this.props,decidedAt:new Date(this.props.decidedAt)}}
}
