import { ObjectId } from 'bson';
import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

/**
 * Canonical Address identity. The Domain depends on the standalone bson package
 * only; MongoDB/Mongoose persistence types never cross this boundary.
 */
export class AddressId {
  private constructor(private readonly value: ObjectId) {}

  static generate(): AddressId {
    return new AddressId(new ObjectId());
  }

  static createFromPlain(value: string): AddressId {
    if (typeof value !== 'string' || !/^[0-9a-f]{24}$/i.test(value)) {
      throw new InvalidAddressValueException('addressId', 'must be exactly 24 hexadecimal characters');
    }
    return new AddressId(new ObjectId(value.toLowerCase()));
  }

  equals(other: AddressId): boolean {
    return other instanceof AddressId && this.value.equals(other.value);
  }

  toString(): string {
    return this.value.toHexString();
  }
}
