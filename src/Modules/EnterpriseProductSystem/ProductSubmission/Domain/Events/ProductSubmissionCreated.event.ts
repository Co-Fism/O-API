export class ProductSubmissionCreatedEvent {
    constructor(
        public readonly submissionId: string,
        public readonly sellerId: string,
        public readonly kind: string,
        public readonly revision: number,
    ) {}
}
