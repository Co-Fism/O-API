import { ObjectId } from "bson";
import { CustomerLevel } from "../Enums/CustomerLevel.enum.js";

export class CustomerRoleLevelChangedEvent {
    public readonly occurredAt: Date;

    constructor(
        public readonly userId: ObjectId,
        public readonly oldRole: CustomerLevel | null,
        public readonly newRole: string,
    ) {
        this.occurredAt = new Date();
    }
}
