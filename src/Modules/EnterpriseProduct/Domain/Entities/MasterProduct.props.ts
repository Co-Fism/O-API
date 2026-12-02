import { MasterProductStatus } from '../Enums/MasterProductStatus.enum.js';

export type MasterProductCreatorRole = 'ADMIN' | 'DEVELOPER';
export type MasterProductIdentifierType = 'GTIN' | 'EAN' | 'UPC' | 'ISBN' | 'MPN' | 'BRAND_SKU' | 'OTHER';

export interface MasterProductIdentifier {
    type: MasterProductIdentifierType;
    value: string;
    issuer?: string | null;
}

export interface MasterProductCreator {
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
    identifiers?: MasterProductIdentifier[];
    expiresAt?: Date | null;
    createdBy: MasterProductCreator;
}

export interface UpdateMasterProductDetailsProps {
    title: string;
    description: string;
    categoryId: string;
    brand?: string | null;
    model?: string | null;
    series?: string | null;
    manufacturerPartNumber?: string | null;
    identifiers?: MasterProductIdentifier[];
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
    identifiers: MasterProductIdentifier[];
    expiresAt: Date | null;
    status: MasterProductStatus;
    createdBy: MasterProductCreator;
    createdAt: Date;
    updatedAt: Date;
}
