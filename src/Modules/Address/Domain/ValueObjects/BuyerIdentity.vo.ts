import { ContactPhone } from './ContactPhone.vo.js';
import { PersonName } from './PersonName.vo.js';

/** Snapshot of the account holder placing/owning the address. It is not the delivery recipient. */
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
