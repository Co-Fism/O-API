import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { SellerProductLinkSchema } from '../../Infrastructure/Schemas/SellerProductLink.schema.js';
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
    private readonly links: Model<SellerProductLinkSchema>,
  ) {}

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

    if (!seller) {
      throw new NotFoundException('Seller not found');
    }

    const isPrivileged = [
      UserRole.ADMIN,
      UserRole.DEVELOPER,
      UserRole.SUPPORT,
    ].includes(actor.role);

    if (seller.ownerUserId !== actor.id && !isPrivileged) {
      throw new NotFoundException('Seller not found');
    }

    // Keep this filter inferred by the installed Mongoose 9 typings.
    // FilterQuery is not exported by the Mongoose version used in this project.
    const filter = {
      sellerId,
      approvalStatus: 'APPROVED',
      masterProductId: { $type: 'string' },
    };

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
