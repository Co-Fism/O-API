import { AggregateRoot } from '../../../../../Shared/Domain/AggregateRoot.js';
import { SellerApplicationStatus as Status } from '../Enums/SellerApplicationStatus.enum.js';
import { SellerApplicationActorType as Actor } from '../Enums/SellerApplicationActorType.enum.js';
import { SellerApplicationException as Error, SellerApplicationErrorReason as Reason } from '../Exceptions/SellerApplication.exception.js';
import { SellerApplicationProfile } from '../ValueObjects/SellerApplicationProfile.value-object.js';
import { SellerApplicationDocument, SellerApplicationDocumentProps } from '../ValueObjects/SellerApplicationDocument.value-object.js';
import { SellerApplicationDecision, SellerApplicationDecisionProps } from '../ValueObjects/SellerApplicationDecision.value-object.js';
import { SellerApplicationProps } from './SellerApplication.props.js';
import { SellerApplicationCreatedEvent } from '../Events/SellerApplicationCreated.event.js';
import { SellerApplicationSubmittedEvent } from '../Events/SellerApplicationSubmitted.event.js';
import { SellerApplicationDecisionRecordedEvent } from '../Events/SellerApplicationDecisionRecorded.event.js';
import { SellerApplicationActivationEvent } from '../Events/SellerApplicationActivation.event.js';
const EDITABLE=[Status.DRAFT,Status.CONTACT_VERIFICATION_PENDING,Status.CHANGES_REQUESTED];
const REVIEWABLE=[Status.PENDING_REVIEW,Status.IN_REVIEW];
export class SellerApplication extends AggregateRoot {
 private constructor(private readonly p:SellerApplicationProps){super()}
 static create(id:string,applicantUserId:string):SellerApplication {
  if(!id?.trim())throw Error.ex(Reason.INVALID_ID); if(!applicantUserId?.trim())throw Error.ex(Reason.APPLICANT_REQUIRED);
  const now=new Date(); const a=new SellerApplication({id:id.trim(),applicantUserId:applicantUserId.trim(),status:Status.DRAFT,profile:{},documentRefs:[],verifiedChannel:null,verifiedContact:null,reviewOwnerId:null,decision:null,activationExpiresAt:null,activationApprovedBy:null,activatedAt:null,submittedAt:null,revision:1,createdAt:now,updatedAt:now});
  a.addEvent(new SellerApplicationCreatedEvent(a.p.id,a.p.applicantUserId)); return a;
 }
 static restore(p:SellerApplicationProps):SellerApplication {
  if(!p.id?.trim()||!p.applicantUserId?.trim())throw Error.ex(Reason.INVALID_ID);
  if(!Object.values(Status).includes(p.status))throw Error.ex(Reason.INVALID_STATUS);
  if(!Number.isSafeInteger(p.revision)||p.revision<1)throw Error.ex(Reason.INVALID_REVISION);
  const profile=SellerApplicationProfile.create(p.profile??{}); const docs=(p.documentRefs??[]).map(d=>SellerApplicationDocument.create(d).toPrimitives()); const decision=p.decision?SellerApplicationDecision.create(p.decision).toPrimitives():null;
  return new SellerApplication({...p,profile:profile.toPrimitives(),documentRefs:docs,decision,createdAt:new Date(p.createdAt),updatedAt:new Date(p.updatedAt)});
 }
 updateProfile(profile:Record<string,unknown>):void {this.ensureEditable();this.p.profile={...this.p.profile,...SellerApplicationProfile.create(profile).toPrimitives()};this.touch()}
 addDocument(d:SellerApplicationDocumentProps):void {this.ensureEditable();const doc=SellerApplicationDocument.create(d);if(this.p.documentRefs.some(x=>x.id===doc.getId()))throw Error.ex(Reason.DOCUMENT_INVALID,'duplicate');if(this.p.documentRefs.length>=10)throw Error.ex(Reason.DOCUMENT_LIMIT_EXCEEDED);this.p.documentRefs.push(doc.toPrimitives());this.touch()}
 removeDocument(id:string):SellerApplicationDocumentProps {this.ensureEditable();const i=this.p.documentRefs.findIndex(x=>x.id===id);if(i<0)throw Error.ex(Reason.DOCUMENT_NOT_FOUND);const d=this.p.documentRefs[i];if(!d)throw Error.ex(Reason.DOCUMENT_NOT_FOUND);this.p.documentRefs.splice(i,1);this.touch();return {...d,uploadedAt:new Date(d.uploadedAt)}}
 requestContactVerification(_channel:'EMAIL'|'SMS'):void {this.ensureEditable();this.p.status=Status.CONTACT_VERIFICATION_PENDING;this.touch()}\n verifyContact(channel:'EMAIL'|'SMS',contact:string):void {this.ensureEditable();if(!contact?.trim())throw Error.ex(Reason.CONTACT_PROOF_REQUIRED);this.p.verifiedChannel=channel;this.p.verifiedContact=contact.trim();this.touch()}
 submitForReview():void {this.ensureEditable();if(SellerApplicationProfile.create(this.p.profile).isEmpty())throw Error.ex(Reason.PROFILE_REQUIRED);if(!this.p.verifiedChannel||!this.p.verifiedContact)throw Error.ex(Reason.CONTACT_PROOF_REQUIRED);this.p.status=Status.PENDING_REVIEW;this.p.submittedAt=new Date();this.p.revision++;this.p.decision=null;this.p.reviewOwnerId=null;this.touch();this.addEvent(new SellerApplicationSubmittedEvent(this.p.id,this.p.applicantUserId,this.p.revision))}
 beginReview(actorId:string):void {this.ensureActor(actorId);if(!REVIEWABLE.includes(this.p.status))this.invalid(Status.IN_REVIEW);this.p.status=Status.IN_REVIEW;this.p.reviewOwnerId=actorId.trim();this.touch()}
 requestChanges(actorId:string,actorType:Actor,reason:string):void {this.recordDecision(Status.CHANGES_REQUESTED,actorId,actorType,reason)}
 approve(actorId:string,actorType:Actor,expiresAt:Date,reason:string|null=null):void {this.ensureActor(actorId);if(!REVIEWABLE.includes(this.p.status))this.invalid(Status.APPROVED_ACTIVATION_PENDING);if(!(expiresAt instanceof Date)||expiresAt.getTime()<=Date.now())throw Error.ex(Reason.ACTIVATION_EXPIRED);this.p.status=Status.APPROVED_ACTIVATION_PENDING;this.p.activationApprovedBy=actorId.trim();this.p.activationExpiresAt=new Date(expiresAt);this.p.decision=SellerApplicationDecision.create({actorId,actorType,reason,decidedAt:new Date()}).toPrimitives();this.touch();this.addEvent(new SellerApplicationDecisionRecordedEvent(this.p.id,this.p.status,actorId.trim(),actorType,reason))}
 reject(actorId:string,actorType:Actor,reason:string):void {this.recordDecision(Status.REJECTED,actorId,actorType,reason);this.p.documentRefs=[]}
 startActivation():void {if(this.p.status!==Status.APPROVED_ACTIVATION_PENDING)this.invalid(Status.ACTIVATION_IN_PROGRESS);if(!this.p.activationExpiresAt||this.p.activationExpiresAt.getTime()<=Date.now())throw Error.ex(Reason.ACTIVATION_EXPIRED);this.p.status=Status.ACTIVATION_IN_PROGRESS;this.touch();this.addEvent(new SellerApplicationActivationEvent(this.p.id,this.p.applicantUserId,'STARTED'))}
 completeActivation():void {if(this.p.status!==Status.ACTIVATION_IN_PROGRESS)this.invalid(Status.COMPLETED);this.p.status=Status.COMPLETED;this.p.activatedAt=new Date();this.touch();this.addEvent(new SellerApplicationActivationEvent(this.p.id,this.p.applicantUserId,'COMPLETED'))}
 declineActivation():void {if(this.p.status!==Status.APPROVED_ACTIVATION_PENDING)this.invalid(Status.DECLINED);this.p.status=Status.DECLINED;this.touch();this.addEvent(new SellerApplicationActivationEvent(this.p.id,this.p.applicantUserId,'DECLINED'))}
 expire():void {if(![Status.APPROVED_ACTIVATION_PENDING,Status.ACTIVATION_IN_PROGRESS].includes(this.p.status))this.invalid(Status.EXPIRED);if(!this.p.activationExpiresAt||this.p.activationExpiresAt.getTime()>Date.now())throw Error.ex(Reason.INVALID_TRANSITION,'not-expired-yet');this.p.status=Status.EXPIRED;this.touch();this.addEvent(new SellerApplicationActivationEvent(this.p.id,this.p.applicantUserId,'EXPIRED'))}
 private recordDecision(status:Status,actorId:string,actorType:Actor,reason:string):void {this.ensureActor(actorId);if(!REVIEWABLE.includes(this.p.status) && !(status===Status.REJECTED && this.p.status===Status.CHANGES_REQUESTED))this.invalid(status);if(!reason?.trim()||reason.trim().length>1000)throw Error.ex(Reason.REASON_REQUIRED);this.p.status=status;this.p.decision=SellerApplicationDecision.create({actorId,actorType,reason:reason.trim(),decidedAt:new Date()}).toPrimitives();this.touch();this.addEvent(new SellerApplicationDecisionRecordedEvent(this.p.id,status,actorId.trim(),actorType,reason.trim()))}
 private ensureEditable():void {if(!EDITABLE.includes(this.p.status))this.invalid(this.p.status)}
 private ensureActor(id:string):void {if(!id?.trim())throw Error.ex(Reason.ACTOR_REQUIRED)}
 private invalid(target:Status):never {throw Error.ex(Reason.INVALID_TRANSITION,this.p.status+' -> '+target)}
 private touch():void {this.p.updatedAt=new Date()}
 getId():string{return this.p.id} getApplicantUserId():string{return this.p.applicantUserId} getStatus():Status{return this.p.status}
 getProfile():Record<string,unknown>{return SellerApplicationProfile.create(this.p.profile).toPrimitives()}
 getDocumentRefs():SellerApplicationDocumentProps[]{return this.p.documentRefs.map(d=>({...d,uploadedAt:new Date(d.uploadedAt)}))}
 getDecision():SellerApplicationDecisionProps|null{return this.p.decision?{...this.p.decision,decidedAt:new Date(this.p.decision.decidedAt)}:null}
 toPrimitives():SellerApplicationProps{return {...this.p,profile:this.getProfile(),documentRefs:this.getDocumentRefs(),decision:this.getDecision(),activationExpiresAt:this.p.activationExpiresAt?new Date(this.p.activationExpiresAt):null,activatedAt:this.p.activatedAt?new Date(this.p.activatedAt):null,submittedAt:this.p.submittedAt?new Date(this.p.submittedAt):null,createdAt:new Date(this.p.createdAt),updatedAt:new Date(this.p.updatedAt)}}
}
