import { InvalidPhonenumberException, PhonenumberErrorReason } from "../Exceptions/Phonenumber.exception.js";

class Phonenumber{
    private static readonly REGEX_VALID=/^(?:(?:\\+98|0098|98|0)?9[0-9]{9}|\\+[1-9][0-9]{7,14})$/
    private constructor(private readonly value:string){}
    static create(value:string){
         const normalized = value
            ?.trim()
            .replace(/[\s\-()]/g, '') ?? '';

        if (!normalized) {
            throw InvalidPhonenumberException.ex(PhonenumberErrorReason.REQUIRED);
        }

        if (!Phonenumber.REGEX_VALID.test(normalized)) {
            throw InvalidPhonenumberException.ex(PhonenumberErrorReason.INVALID_FORMAT);
        }
        return new Phonenumber(normalized);
    }
     getValue(): string {
        return this.value;
    }
    toDisplayFormat(): string {
        // Keep international E.164 values intact; retain the legacy Iranian national display.
        if (this.value.startsWith('+')) return this.value;
        return `${this.value.slice(0, 4)} ${this.value.slice(4, 7)} ${this.value.slice(7)}`;
    }
    equals(other: Phonenumber): boolean {
        return this.value === other.value;
    }
     
}
export{Phonenumber}