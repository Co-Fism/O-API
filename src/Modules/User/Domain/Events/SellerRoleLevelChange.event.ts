import { ObjectId } from "bson";
import { SellerLevel } from "../Enums/SellerLevel.enum.js";

export class SellerRoleLevelChangedEvent {
    public readonly occurredAt: Date;

    constructor(
        public readonly userId: ObjectId,
        public readonly oldRole: SellerLevel | null,
        public readonly newRole: string,
    ) {
        this.occurredAt = new Date();
    }
}
