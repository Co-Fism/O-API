import { invariant } from '../Exceptions/otp-domain.error.js';
import { OtpStringValueObject } from '../ValueObjects/otp-value-object.js';

/** Identity-bearing domain entity base; equality is based on typed identity. */
export abstract class OtpEntity<TId extends OtpStringValueObject> {
  protected constructor(public readonly identity: TId) {
    invariant(identity.toString().length > 0, 'INVALID_ARGUMENT', 'Entity identity is required.');
  }
  public equals(other: OtpEntity<OtpStringValueObject>): boolean {
    return this.constructor === other.constructor && this.identity.equals(other.identity);
  }
}
