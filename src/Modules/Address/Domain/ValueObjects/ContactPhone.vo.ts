import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

/** E.164 phone representation. Country-specific input normalization belongs in an application adapter. */
export class ContactPhone {
    private constructor(private readonly value: string) {}

    static create(value: string): ContactPhone {
        const normalized = value?.trim();
        if (!normalized || !/^\\+[1-9]\\d{7,14}$/.test(normalized)) {
            throw new InvalidAddressValueException('phone', 'must be a valid E.164 number');
        }
        return new ContactPhone(normalized);
    }

    getValue(): string { return this.value; }
}
