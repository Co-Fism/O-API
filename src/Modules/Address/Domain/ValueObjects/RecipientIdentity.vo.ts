import { ContactPhone } from './ContactPhone.vo.js';
import { PersonName } from './PersonName.vo.js';
import { BuyerIdentity } from './BuyerIdentity.vo.js';

/** Delivery recipient is independent from the buyer, even when the recipient is the buyer. */
export class RecipientIdentity {
    private constructor(
        private readonly fullName: PersonName,
        private readonly phone: ContactPhone,
        private readonly buyerRecipient: boolean,
    ) {}

    static create(props: { fullName: string; phone: string }): RecipientIdentity {
        return new RecipientIdentity(
            PersonName.create(props.fullName),
            ContactPhone.create(props.phone),
            false,
        );
    }

    /** The only supported way to mark the buyer as recipient guarantees identical snapshot values. */
    static sameAsBuyer(buyer: BuyerIdentity): RecipientIdentity {
        return new RecipientIdentity(
            PersonName.create(buyer.getFullName()),
            ContactPhone.create(buyer.getPhone()),
            true,
        );
    }

    getFullName(): string { return this.fullName.getValue(); }
    getPhone(): string { return this.phone.getValue(); }
    isBuyer(): boolean { return this.buyerRecipient; }
}
