
import { randomUUID } from 'node:crypto';

export abstract class DomainEvent<T extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>> {
  readonly eventId = randomUUID();
  readonly occurredAt = new Date();
  protected constructor(readonly aggregateId:string, readonly aggregateVersion:number, readonly payload:T) {}
  abstract readonly eventName:string;
  abstract readonly eventVersion:number;
}
export abstract class AggregateRoot {
  private currentVersion:number;
  private readonly events:DomainEvent[]=[];
  protected constructor(version=0){this.currentVersion=version;}
  protected recordEvent<T extends DomainEvent>(factory:(nextVersion:number)=>T):T {
    const event=factory(this.currentVersion+1); this.currentVersion++; this.events.push(event); return event;
  }
  get version():number{return this.currentVersion;}
  pullDomainEvents():DomainEvent[]{const result=[...this.events];this.events.length=0;return result;}
  peekDomainEvents():readonly DomainEvent[]{return [...this.events];}
}
export abstract class ValueObject {
  protected abstract components():readonly unknown[];
  equals(other:ValueObject|null|undefined):boolean {
    return !!other && this.constructor===other.constructor && JSON.stringify(this.components())===JSON.stringify(other.components());
  }
}
export class PCCUsersDomainException extends Error {
  readonly name='PCCUsersDomainException';
  constructor(readonly code:string,readonly reason:PCCUsersErrorReason,message:string,readonly details?:Readonly<Record<string,unknown>>) {
    super(message);Object.setPrototypeOf(this,new.target.prototype);
  }
}
export enum PCCUsersErrorReason {
  INVALID_IDENTIFIER='INVALID_IDENTIFIER',INVALID_VALUE='INVALID_VALUE',DUPLICATE_ASSIGNMENT='DUPLICATE_ASSIGNMENT',
  ASSIGNMENT_NOT_FOUND='ASSIGNMENT_NOT_FOUND',SELF_ESCALATION='SELF_ESCALATION',INSUFFICIENT_DELEGATION='INSUFFICIENT_DELEGATION',
  PROTECTED_DEFINITION='PROTECTED_DEFINITION',CUSTOM_DEFINITION_NOT_SUPPORTED='CUSTOM_DEFINITION_NOT_SUPPORTED',
  INVALID_ROLE_LEVEL='INVALID_ROLE_LEVEL',INVALID_STATUS_TRANSITION='INVALID_STATUS_TRANSITION',INVALID_POLICY='INVALID_POLICY',
  APPROVAL_REQUIRED='APPROVAL_REQUIRED',SELF_APPROVAL='SELF_APPROVAL',SCOPE_VIOLATION='SCOPE_VIOLATION',
  INVALID_DELEGATION='INVALID_DELEGATION',EXPIRED='EXPIRED',CONFLICT='CONFLICT'
}
export function domainError(code:string,reason:PCCUsersErrorReason,message:string,details?:Record<string,unknown>):never {
  throw new PCCUsersDomainException(code,reason,message,details);
}
