import { ObjectId } from "bson";
import { AdminLevel } from "../Enums/AdminLevel.enum.js";

export class AdminRoleLevelChangedEvent {
    public readonly occurredAt: Date;

    constructor(
        public readonly userId: ObjectId,
        public readonly oldRole: AdminLevel | null,
        public readonly newRole: string,
    ) {
        this.occurredAt = new Date();
    }
}
