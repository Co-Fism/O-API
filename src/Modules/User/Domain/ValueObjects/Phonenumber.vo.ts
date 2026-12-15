import { InvalidPhonenumberException, PhonenumberErrorReason } from "../Exceptions/Phonenumber.exception.js";

class Phonenumber {
    private static readonly IR_NATIONAL_REGEX = /^(?:\+98|0098|98|0)?9[0-9]{9}$/;
    private static readonly IR_E164_PREFIX = '+98';
    private static readonly E164_REGEX = /^\+[1-9][0-9]{7,14}$/;

    private constructor(private readonly value: string) {}

    static create(value: string) {
        const input = value
            ?.replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
            .replace(/[٠-٩]/gu, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
            .trim()
            .replace(/[\s\-()]/gu, '') ?? '';

        if (!input) {
            throw InvalidPhonenumberException.ex(PhonenumberErrorReason.REQUIRED);
        }

        if (this.IR_NATIONAL_REGEX.test(input)) {
            const national = input
                .replace(/^(?:\+98|0098|98)/u, '')
                .replace(/^0/u, '');
            return new Phonenumber(Phonenumber.IR_E164_PREFIX + national);
        }

        if (!this.E164_REGEX.test(input)) {
            throw InvalidPhonenumberException.ex(PhonenumberErrorReason.INVALID_FORMAT);
        }
        return new Phonenumber(input);
    }

    getValue(): string { return this.value; }

    /**
     * Includes legacy Iranian storage representations so existing accounts remain
     * discoverable after the canonical E.164 representation is introduced.
     */
    getLookupValues(): readonly string[] {
        if (!this.value.startsWith(Phonenumber.IR_E164_PREFIX)) return [this.value];
        const national = this.value.slice(Phonenumber.IR_E164_PREFIX.length);
        return [
            this.value,
            '0' + national,
            '98' + national,
            '0098' + national,
            national,
        ];
    }

    toDisplayFormat(): string {
        if (this.value.startsWith(Phonenumber.IR_E164_PREFIX) && /^9[0-9]{9}$/.test(this.value.slice(3))) {
            const national = '0' + this.value.slice(3);
            return national.slice(0, 4) + ' ' + national.slice(4, 7) + ' ' + national.slice(7);
        }
        return this.value;
    }

    equals(other: Phonenumber): boolean { return this.value === other.value; }
}

export { Phonenumber };
