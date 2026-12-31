import { invariant } from '../Exceptions/otp-domain.error.js';

/** Base for immutable, normalized domain value objects. */
export abstract class OtpStringValueObject {
  protected readonly value: string;
  protected constructor(value: string, label: string) {
    const normalized = value.trim();
    invariant(normalized.length > 0, 'INVALID_ARGUMENT', `${label} is required.`);
    invariant(normalized.length <= 256, 'INVALID_ARGUMENT', `${label} is too long.`);
    this.value = normalized;
    Object.freeze(this);
  }
  public equals(other: OtpStringValueObject): boolean {
    return this.constructor === other.constructor && this.value === other.value;
  }
  public toString(): string { return this.value; }
  public toJSON(): string { return this.value; }
}
