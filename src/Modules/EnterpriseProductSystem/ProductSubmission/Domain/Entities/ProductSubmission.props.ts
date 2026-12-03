import { ProductSubmissionKind } from '../Enums/ProductSubmissionKind.enum.js';
import { ProductSubmissionStatus } from '../Enums/ProductSubmissionStatus.enum.js';
import { ProductSubmissionActorType } from '../Enums/ProductSubmissionActorType.enum.js';
import { ProductSubmissionPayloadProps } from '../ValueObjects/ProductSubmissionPayload.value-object.js';

export interface ProductSubmissionDecisionProps {
    actorId: string;
    actorType: ProductSubmissionActorType;
    reason?: string;
    decidedAt: Date;
}

export interface CreateProductSubmissionProps {
    id: string;
    sellerId: string;
    submittedByUserId: string;
    kind: ProductSubmissionKind;
    payload: ProductSubmissionPayloadProps;
    targetMasterProductId?: string | null;
    revision?: number;
    supersedesSubmissionId?: string | null;
}

export interface RestoreProductSubmissionProps extends CreateProductSubmissionProps {
    status: ProductSubmissionStatus;
    decision?: ProductSubmissionDecisionProps | null;
    createdAt: Date;
    updatedAt: Date;
}
