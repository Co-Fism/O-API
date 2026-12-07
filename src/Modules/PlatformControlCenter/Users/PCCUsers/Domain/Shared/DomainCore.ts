import {
  AggregateRoot,
  DomainEvent,
  ValueObject,
} from '../../../../../../Shared/Domain/DomainCore.js';

export { AggregateRoot, DomainEvent, ValueObject };

export class PCCUsersDomainException extends Error {
  readonly name = 'PCCUsersDomainException';

  constructor(
    readonly code: string,
    readonly reason: PCCUsersErrorReason,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export enum PCCUsersErrorReason {
  INVALID_IDENTIFIER = 'INVALID_IDENTIFIER',
  INVALID_VALUE = 'INVALID_VALUE',
  DUPLICATE_ASSIGNMENT = 'DUPLICATE_ASSIGNMENT',
  ASSIGNMENT_NOT_FOUND = 'ASSIGNMENT_NOT_FOUND',
  SELF_ESCALATION = 'SELF_ESCALATION',
  INSUFFICIENT_DELEGATION = 'INSUFFICIENT_DELEGATION',
  PROTECTED_DEFINITION = 'PROTECTED_DEFINITION',
  CUSTOM_DEFINITION_NOT_SUPPORTED = 'CUSTOM_DEFINITION_NOT_SUPPORTED',
  INVALID_ROLE_LEVEL = 'INVALID_ROLE_LEVEL',
  INVALID_STATUS_TRANSITION = 'INVALID_STATUS_TRANSITION',
  INVALID_POLICY = 'INVALID_POLICY',
  APPROVAL_REQUIRED = 'APPROVAL_REQUIRED',
  SELF_APPROVAL = 'SELF_APPROVAL',
  SCOPE_VIOLATION = 'SCOPE_VIOLATION',
  INVALID_DELEGATION = 'INVALID_DELEGATION',
  EXPIRED = 'EXPIRED',
  CONFLICT = 'CONFLICT',
}

export function domainError(
  code: string,
  reason: PCCUsersErrorReason,
  message: string,
  details?: Record<string, unknown>,
): never {
  throw new PCCUsersDomainException(code, reason, message, details);
}
