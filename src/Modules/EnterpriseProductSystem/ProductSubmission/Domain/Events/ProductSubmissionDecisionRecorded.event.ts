export class ProductSubmissionDecisionRecordedEvent {
    constructor(
        public readonly submissionId: string,
        public readonly status: string,
        public readonly actorId: string,
        public readonly actorType: string,
        public readonly reason: string | null,
    ) {}
}
