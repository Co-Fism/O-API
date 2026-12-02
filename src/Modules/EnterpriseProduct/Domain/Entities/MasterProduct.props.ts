import { MasterProductStatus } from '../Enums/MasterProductStatus.enum.js';
import { MasterProductCreatorRole } from '../Enums/MasterProductCreatorRole.enum.js';
import { MasterProductIdentifierType } from '../Enums/MasterProductIdentifierType.enum.js';

export interface MasterProductIdentifierProps {
    type: MasterProductIdentifierType;
    value: string;
    issuer?: string | null;
}

export interface MasterProductCreatorProps {
    actorId: string;
    role: MasterProductCreatorRole;
}

export interface CreateMasterProductProps {
    title: string;
    description: string;
    categoryId: string;
    brand?: string | null;
    model?: string | null;
    series?: string | null;
    manufacturerPartNumber?: string | null;
    identifiers?: MasterProductIdentifierProps[];
    tagIds?: string[];
    expiresAt?: Date | null;
    createdBy: MasterProductCreatorProps;
}

export interface UpdateMasterProductDetailsProps {
    title: string;
    description: string;
    categoryId: string;
    brand?: string | null;
    model?: string | null;
    series?: string | null;
    manufacturerPartNumber?: string | null;
    identifiers?: MasterProductIdentifierProps[];
    tagIds?: string[];
    expiresAt?: Date | null;
}

export interface RestoreMasterProductProps {
    id: string;
    title: string;
    description: string;
    categoryId: string;
    brand: string | null;
    model: string | null;
    series: string | null;
    manufacturerPartNumber: string | null;
    identifiers: MasterProductIdentifierProps[];
    tagIds?: string[];
    expiresAt: Date | null;
    status: MasterProductStatus;
    createdBy: MasterProductCreatorProps;
    createdAt: Date;
    updatedAt: Date;
}
