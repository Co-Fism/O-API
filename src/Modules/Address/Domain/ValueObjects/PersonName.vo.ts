import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

/** A person's display name; buyer and recipient identities use separate instances. */
export class PersonName {
    private constructor(private readonly value: string) {}

    static create(value: string): PersonName {
        const normalized = value?.normalize('NFC').trim().replace(/\\s+/gu, ' ');
        if (!normalized || normalized.length > 160 || /[\\u0000-\\u001F\\u007F]/u.test(normalized)) {
            throw new InvalidAddressValueException('personName', 'must contain 1-160 printable characters');
        }
        return new PersonName(normalized);
    }

    getValue(): string { return this.value; }
}
