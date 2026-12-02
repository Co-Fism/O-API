import { Seller } from '../Entities/Seller.entity.js';

export interface ISellerRepository {
  findById(id: string): Promise<Seller | null>;
  findBySlug(slug: string): Promise<Seller | null>;
  findMany(ownerUserId?: string): Promise<Seller[]>;
  findPublicById(id: string): Promise<Seller | null>;
  findPublicBySlug(slug: string): Promise<Seller | null>;
  findPublicMany(): Promise<Seller[]>;
  save(seller: Seller): Promise<void>;
}
