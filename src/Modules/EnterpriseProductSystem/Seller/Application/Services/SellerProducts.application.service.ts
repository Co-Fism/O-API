import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { SellerStatus } from '../../Domain/Enums/SellerStatus.enum.js';
import {
  SellerProductLinkDocument,
  SellerProductLinkSchema,
} from '../../Infrastructure/Schemas/SellerProductLink.schema.js';
import {
  SellerDocument,
  SellerSchema,
} from '../../Infrastructure/Schemas/Seller.schema.js';
import { SellerActor } from './Seller.application.service.js';

@Injectable()
export class SellerProductsApplicationService {
  constructor(
    @InjectModel(SellerSchema.name)
    private readonly sellers: Model<SellerDocument>,
    @InjectModel(SellerProductLinkSchema.name)
    private readonly links: Model<SellerProductLinkDocument>,
  ) {}

  async listPublic(sellerId: string, page = 1, limit = 20) {
    const seller = await this.sellers
      .findOne({ _id: sellerId, status: SellerStatus.ACTIVE })
      .select('_id')
      .exec();
    if (!seller) throw new NotFoundException('Seller not found');
    return this.findApprovedProducts(sellerId, page, limit);
  }

  async list(
    sellerId: string,
    actor: SellerActor,
    page = 1,
    limit = 20,
  ) {
    const seller = await this.sellers
      .findById(sellerId)
      .select('ownerUserId')
      .exec();
    if (!seller) throw new NotFoundException('Seller not found');

    const isPrivileged = [
      UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT,
    ].includes(actor.role);
    if (seller.ownerUserId !== actor.id && !isPrivileged) {
      throw new NotFoundException('Seller not found');
    }
    return this.findApprovedProducts(sellerId, page, limit);
  }

  private async findApprovedProducts(sellerId: string, page: number, limit: number) {
    const filter = { sellerId, approvalStatus: 'APPROVED' };
    const [items, total] = await Promise.all([
      this.links
        .find(filter)
        .select('sellerProductId masterProductId approvedAt')
        .sort({ approvedAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.links.countDocuments(filter).exec(),
    ]);
    return {
      sellerId,
      items: items.map((item) => ({
        sellerProductId: item.sellerProductId,
        masterProductId: item.masterProductId,
        approvedAt: item.approvedAt ?? null,
      })),
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    };
  }
}
