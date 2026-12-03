import { MasterProductStatus } from '../Enums/MasterProductStatus.enum.js';

export class MasterProductInventoryStatusChangedEvent {
    readonly occurredAt: Date;

    constructor(
        public readonly masterProductId: string,
        public readonly previousStatus: MasterProductStatus,
        public readonly currentStatus: MasterProductStatus,
        public readonly aggregateStock: number,
    ) {
        this.occurredAt = new Date();
    }
}
