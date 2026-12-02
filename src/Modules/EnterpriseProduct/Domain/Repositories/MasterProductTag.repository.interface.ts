import { MasterProductTag } from '../Entities/MasterProductTag.entity.js';

export interface MasterProductTagQuery {
    page: number;
    limit: number;
    q?: string;
    group?: string;
    isActive?: boolean;
}

export interface MasterProductTagListResult {
    items: MasterProductTag[];
    total: number;
    page: number;
    limit: number;
    pages: number;
}

export interface IMasterProductTagRepository {
    findById(id: string): Promise<MasterProductTag | null>;
    findMany(query: MasterProductTagQuery): Promise<MasterProductTagListResult>;
    save(tag: MasterProductTag): Promise<void>;
    deleteById(id: string): Promise<void>;
    countProductsUsingTag(id: string): Promise<number>;
    countActiveByIds(ids: string[]): Promise<number>;
}
