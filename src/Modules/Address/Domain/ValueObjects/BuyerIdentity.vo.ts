import { ContactPhone } from './ContactPhone.vo.js';
import { PersonName } from './PersonName.vo.js';

/** Address-scoped buyer/sender snapshot. This is not the canonical User account profile. */
export class BuyerIdentity {
    private constructor(
        private readonly fullName: PersonName,
        private readonly phone: ContactPhone,
    ) {}

    static create(props: { fullName: string; phone: string }): BuyerIdentity {
        return new BuyerIdentity(PersonName.create(props.fullName), ContactPhone.create(props.phone));
    }

    getFullName(): string { return this.fullName.getValue(); }
    getPhone(): string { return this.phone.getValue(); }
}
