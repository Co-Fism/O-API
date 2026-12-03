import { Seller } from '../Entities/Seller.entity.js';
import { SellerStatus, SellerVerificationStatus } from '../Enums/SellerStatus.enum.js';

export interface SellerListQuery {
  page: number;
  limit: number;
  q?: string;
  status?: SellerStatus;
  verificationStatus?: SellerVerificationStatus;
  minRating?: number;
  maxRating?: number;
  minProducts?: number;
  maxProducts?: number;
  minCompletedOrders?: number;
  maxCompletedOrders?: number;
  tags?: string[];
  fields?: string[];
  createdFrom?: Date;
  createdTo?: Date;
  sortBy?: 'createdAt' | 'updatedAt' | 'name' | 'rating' | 'productsCount' | 'activity';
  sortOrder?: 'asc' | 'desc';
}

export interface SellerListResult {
  items: Array<{ seller: Seller; productsCount: number }>;
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export interface ISellerRepository {
  findById(id: string): Promise<Seller | null>;
  findBySlug(slug: string): Promise<Seller | null>;
  findMany(query: SellerListQuery, ownerUserId?: string): Promise<SellerListResult>;
  findPublicById(id: string): Promise<Seller | null>;
  findPublicBySlug(slug: string): Promise<Seller | null>;
  findPublicMany(query: SellerListQuery): Promise<SellerListResult>;
  save(seller: Seller): Promise<void>;
}
