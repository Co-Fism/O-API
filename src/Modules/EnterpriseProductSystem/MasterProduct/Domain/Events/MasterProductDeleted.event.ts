export class MasterProductDeletedEvent {
    readonly occurredAt: Date;

    constructor(public readonly masterProductId: string) {
        this.occurredAt = new Date();
    }
}
