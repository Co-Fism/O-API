import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { Seller } from '../../Domain/Entities/Seller.entity.js';
import { SellerStatus } from '../../Domain/Enums/SellerStatus.enum.js';
import { SellerTagSource } from '../../Domain/Enums/SellerTagSource.enum.js';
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
    if (!/^[a-f\d]{24}$/i.test(id)) return null;
    const document = await this.model.findById(id).exec();
    return document ? this.restore(document) : null;
  }

  async findBySlug(slug: string): Promise<Seller | null> {
    const document = await this.model.findOne({ slug }).exec();
    return document ? this.restore(document) : null;
  }

  async findMany(ownerUserId?: string): Promise<Seller[]> {
    const documents = await this.model
      .find(ownerUserId ? { ownerUserId } : {})
      .sort({ createdAt: -1 })
      .limit(100)
      .exec();
    return documents.map((document) => this.restore(document));
  }

  async findPublicById(id: string): Promise<Seller | null> {
    if (!/^[a-f\d]{24}$/i.test(id)) return null;
    const document = await this.model
      .findOne({ _id: id, status: SellerStatus.ACTIVE })
      .exec();
    return document ? this.restore(document) : null;
  }

  async findPublicBySlug(slug: string): Promise<Seller | null> {
    const document = await this.model
      .findOne({ slug, status: SellerStatus.ACTIVE })
      .exec();
    return document ? this.restore(document) : null;
  }

  async findPublicMany(): Promise<Seller[]> {
    const documents = await this.model
      .find({ status: SellerStatus.ACTIVE })
      .sort({ createdAt: -1 })
      .limit(100)
      .exec();
    return documents.map((document) => this.restore(document));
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

  private restore(document: SellerDocument): Seller {
    const persistence = document.toObject();
    const tags = (document.tags ?? []).map((tag) => {
      const source = Object.values(SellerTagSource).find(
        (candidate) => candidate === tag.source,
      );

      if (!source) {
        throw new Error(`Invalid persisted seller tag source: ${String(tag.source)}`);
      }

      return {
        key: tag.key,
        label: tag.label,
        source,
        assignedBy: tag.assignedBy,
        assignedAt: new Date(tag.assignedAt),
      };
    });

    return Seller.restore({
      ...persistence,
      id: document._id.toString(),
      tags,
    });
  }
}
