import { ObjectId } from "bson";

export class CustomerRoleLevelChangedEvent {
    public readonly occurredAt: Date;

    constructor(
        public readonly userId: ObjectId,
        public readonly oldRole: string,
        public readonly newRole: string,
    ) {
        this.occurredAt = new Date();
    }
}
