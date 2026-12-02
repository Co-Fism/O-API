import { MasterProductStatus } from '../Enums/MasterProductStatus.enum.js';

export type MasterProductCreatorRole = 'ADMIN' | 'DEVELOPER';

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
    createdBy: MasterProductCreator;
}

export interface UpdateMasterProductDetailsProps {
    title: string;
    description: string;
    categoryId: string;
    brand?: string | null;
    model?: string | null;
}

export interface RestoreMasterProductProps {
    id: string;
    title: string;
    description: string;
    categoryId: string;
    brand: string | null;
    model: string | null;
    status: MasterProductStatus;
    createdBy: MasterProductCreator;
    createdAt: Date;
    updatedAt: Date;
}
