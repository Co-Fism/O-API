import { MasterProduct } from '../Entities/MasterProduct.entity.js';
import { MasterProductStatus } from '../Enums/MasterProductStatus.enum.js';

export interface MasterProductListQuery {
    page: number;
    limit: number;
    q?: string;
    categoryId?: string;
    status?: MasterProductStatus;
    brand?: string;
    model?: string;
    series?: string;
    tagIds?: string[];
    tagMatch?: 'any' | 'all';
    createdFrom?: Date;
    createdTo?: Date;
    sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'brand' | 'status' | 'relevance';
    sortOrder?: 'asc' | 'desc';
}

export interface MasterProductListResult {
    items: MasterProduct[];
    total: number;
    page: number;
    limit: number;
    pages: number;
}

export interface IMasterProductRepository {
    findById(id: string): Promise<MasterProduct | null>;
    findMany(query: MasterProductListQuery): Promise<MasterProductListResult>;
    save(product: MasterProduct): Promise<void>;
    deleteById(id: string): Promise<void>;
}
