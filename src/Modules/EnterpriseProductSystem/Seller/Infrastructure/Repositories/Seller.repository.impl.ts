import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { Seller } from '../../Domain/Entities/Seller.entity.js';
import { ISellerRepository } from '../../Domain/Repositories/Seller.repository.interface.js';
import {
  SellerDocument,
  SellerSchema,
} from '../Schemas/Seller.schema.js';

@Injectable()
export class SellerRepository implements ISellerRepository {
  constructor(
    @InjectModel(SellerSchema.name)
    private readonly model: Model<SellerDocument>,
  ) {}

  async findById(id: string): Promise<Seller | null> {
    if (!/^[a-f\d]{24}$/i.test(id)) {
      return null;
    }

    const document = await this.model.findById(id).exec();

    if (!document) {
      return null;
    }

    return Seller.restore({
      ...document.toObject(),
      id: document._id.toString(),
    });
  }

  async findBySlug(slug: string): Promise<Seller | null> {
    const document = await this.model.findOne({ slug }).exec();

    if (!document) {
      return null;
    }

    return Seller.restore({
      ...document.toObject(),
      id: document._id.toString(),
    });
  }

  async findMany(ownerUserId?: string): Promise<Seller[]> {
    const documents = await this.model
      .find(ownerUserId ? { ownerUserId } : {})
      .sort({ createdAt: -1 })
      .limit(100)
      .exec();

    return documents.map((document) =>
      Seller.restore({
        ...document.toObject(),
        id: document._id.toString(),
      }),
    );
  }

  async save(seller: Seller): Promise<void> {
    await this.model
      .replaceOne(
        { _id: seller.getId() },
        seller.toJSON(),
        { upsert: true, runValidators: true },
      )
      .exec();
  }
}
