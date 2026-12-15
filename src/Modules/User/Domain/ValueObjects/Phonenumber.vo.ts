import { InvalidPhonenumberException, PhonenumberErrorReason } from "../Exceptions/Phonenumber.exception.js";

class Phonenumber {
    private static readonly IR_NATIONAL_REGEX = /^(?:\+98|0098|98|0)?9[0-9]{9}$/;
    private static readonly E164_REGEX = /^\+[1-9][0-9]{7,14}$/;

    private constructor(private readonly value: string) {}

    static create(value: string) {
        const normalized = value
            ?.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
            .replace(/[٠-٩]/gu, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
            .trim()
            .replace(/[\s\-()]/gu, '') ?? '';

        if (!normalized) {
            throw InvalidPhonenumberException.ex(PhonenumberErrorReason.REQUIRED);
        }

        if (!this.IR_NATIONAL_REGEX.test(normalized) && !this.E164_REGEX.test(normalized)) {
            throw InvalidPhonenumberException.ex(PhonenumberErrorReason.INVALID_FORMAT);
        }
        return new Phonenumber(normalized);
    }

    getValue(): string { return this.value; }

    toDisplayFormat(): string {
        if (/^0?9[0-9]{9}$/.test(this.value)) {
            const national = this.value.startsWith('0') ? this.value : '0' + this.value;
            return national.slice(0, 4) + ' ' + national.slice(4, 7) + ' ' + national.slice(7);
        }
        return this.value;
    }

    equals(other: Phonenumber): boolean { return this.value === other.value; }
}

export { Phonenumber };
