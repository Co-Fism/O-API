import { SellerApplicationStatus } from '../Enums/SellerApplicationStatus.enum.js';
import { SellerApplicationDocumentProps } from '../ValueObjects/SellerApplicationDocument.value-object.js';
import { SellerApplicationDecisionProps } from '../ValueObjects/SellerApplicationDecision.value-object.js';

export interface SellerApplicationProps {
  id: string;
  applicantUserId: string;
  status: SellerApplicationStatus;
  profile: Record<string, unknown>;
  documentRefs: SellerApplicationDocumentProps[];
  verifiedChannel: 'EMAIL' | 'SMS' | null;
  verifiedContact: string | null;
  reviewOwnerId: string | null;
  decision: SellerApplicationDecisionProps | null;
  activationExpiresAt: Date | null;
  activationApprovedBy: string | null;
  activatedAt: Date | null;
  submittedAt: Date | null;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}
