export class UserStatusChangedEvent {
    public readonly occurredAt: Date;

    constructor(
        public readonly userId: string,
        public readonly actorId: string,
        public readonly actorRole: string,
        public readonly previousStatus: string,
        public readonly newStatus: string,
        public readonly reason: string | null,
    ) {
        this.occurredAt = new Date();
    }
}
