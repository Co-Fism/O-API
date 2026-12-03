export class ProductSubmissionSubmittedEvent {
    constructor(
        public readonly submissionId: string,
        public readonly sellerId: string,
        public readonly submittedByUserId: string,
        public readonly revision: number,
    ) {}
}
