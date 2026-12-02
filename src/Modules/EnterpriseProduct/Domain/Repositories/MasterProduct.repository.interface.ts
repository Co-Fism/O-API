import { MasterProduct } from '../Entities/MasterProduct.entity.js';

export interface IMasterProductRepository {
    findById(id: string): Promise<MasterProduct | null>;
    save(product: MasterProduct): Promise<void>;
    deleteById(id: string): Promise<void>;
}
