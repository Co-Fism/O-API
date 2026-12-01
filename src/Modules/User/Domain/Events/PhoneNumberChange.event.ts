import { ObjectId } from "bson";

class PhoneNumberChangedEvent {
    public readonly occurredAt: Date;

    constructor(
        public readonly userId: ObjectId,
        public readonly oldPhonenumber: string | null,
        public readonly newPhonenumber: string,
    ) {
        this.occurredAt = new Date();
    }
}
export{PhoneNumberChangedEvent}