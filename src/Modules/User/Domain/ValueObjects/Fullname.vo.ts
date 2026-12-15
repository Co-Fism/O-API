import { InvalidFullnameException, FullnameErrorReason } from "../Exceptions/Fullname.exception.js";

class Fullname {
    private static readonly MIN_LENGTH = 3;
    private static readonly MAX_LENGTH = 100;
    private static readonly VALID_REGEX = /^[\\p{L}\\p{M}]+(?:[ .’'\\-][\\p{L}\\p{M}]+)*$/u;

    private constructor(private readonly value: string) { }

    static create(value: string): Fullname {
        if (typeof value !== 'string') {
            throw InvalidFullnameException.ex(FullnameErrorReason.INVALID_CHARS);
        }
        const normalized = value.normalize('NFC').trim().replace(/\\s+/gu, ' ');
        if (normalized.length < this.MIN_LENGTH) {
            throw InvalidFullnameException.ex(FullnameErrorReason.TOO_SHORT);
        }
        if (normalized.length > this.MAX_LENGTH) {
            throw InvalidFullnameException.ex(FullnameErrorReason.TOO_LONG);
        }
        if (!this.VALID_REGEX.test(normalized)) {
            throw InvalidFullnameException.ex(FullnameErrorReason.INVALID_CHARS);
        }
        return new Fullname(normalized);
    }

    getValue(): string { return this.value; }
    equals(other: Fullname): boolean { return this.value === other.value; }
    toString(): string { return this.value; }
}

export { Fullname };
