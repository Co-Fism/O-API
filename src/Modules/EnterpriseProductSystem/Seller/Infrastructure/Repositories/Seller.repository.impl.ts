import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage } from 'mongoose';

import { Seller } from '../../Domain/Entities/Seller.entity.js';
import { SellerStatus } from '../../Domain/Enums/SellerStatus.enum.js';
import { SellerTagSource } from '../../Domain/Enums/SellerTagSource.enum.js';
import {
  ISellerRepository, SellerListQuery, SellerListResult,
} from '../../Domain/Repositories/Seller.repository.interface.js';
import {
  SellerDocument, SellerSchema,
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

  findMany(query: SellerListQuery, ownerUserId?: string): Promise<SellerListResult> {
    return this.queryMany(query, ownerUserId ? { ownerUserId } : {});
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

  findPublicMany(query: SellerListQuery): Promise<SellerListResult> {
    return this.queryMany(query, { status: SellerStatus.ACTIVE });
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

  private async queryMany(
    query: SellerListQuery,
    baseMatch: Record<string, unknown>,
  ): Promise<SellerListResult> {
    const match: Record<string, unknown> = { ...baseMatch };
    if (baseMatch.status === SellerStatus.ACTIVE) match.status = SellerStatus.ACTIVE;
    else if (query.status) match.status = query.status;
    if (query.verificationStatus) match.verificationStatus = query.verificationStatus;
    if (query.minRating !== undefined || query.maxRating !== undefined) {
      match['rating.average'] = {
        ...(query.minRating !== undefined ? { $gte: query.minRating } : {}),
        ...(query.maxRating !== undefined ? { $lte: query.maxRating } : {}),
      };
    }
    if (query.minCompletedOrders !== undefined || query.maxCompletedOrders !== undefined) {
      match['metrics.completedOrders'] = {
        ...(query.minCompletedOrders !== undefined ? { $gte: query.minCompletedOrders } : {}),
        ...(query.maxCompletedOrders !== undefined ? { $lte: query.maxCompletedOrders } : {}),
      };
    }
    if (query.tags?.length) match['tags.key'] = { $in: query.tags };
    if (query.createdFrom || query.createdTo) {
      match.createdAt = {
        ...(query.createdFrom ? { $gte: query.createdFrom } : {}),
        ...(query.createdTo ? { $lte: query.createdTo } : {}),
      };
    }
    if (query.q?.trim()) {
      const escaped = query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\query.q.trim().replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')');
      match.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { slug: { $regex: escaped, $options: 'i' } },
        { description: { $regex: escaped, $options: 'i' } },
      ];
    }

    const sortField = query.sortBy === 'rating'
      ? 'rating.average'
      : query.sortBy === 'activity'
        ? 'metrics.completedOrders'
        : query.sortBy ?? 'createdAt';
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    const pipeline: PipelineStage[] = [
      { $match: match },
      {
        $lookup: {
          from: 'seller_product_links',
          let: { sellerId: { $toString: '$_id' } },
          pipeline: [
            { $match: { $expr: { $and: [
              { $eq: ['$sellerId', '$$sellerId'] },
              { $eq: ['$approvalStatus', 'APPROVED'] },
            ] } } },
            { $count: 'count' },
          ],
          as: 'approvedProductStats',
        },
      },
      {
        $addFields: {
          productsCount: {
            $ifNull: [{ $arrayElemAt: ['$approvedProductStats.count', 0] }, 0],
          },
        },
      },
    ];

    if (query.minProducts !== undefined || query.maxProducts !== undefined) {
      pipeline.push({
        $match: {
          productsCount: {
            ...(query.minProducts !== undefined ? { $gte: query.minProducts } : {}),
            ...(query.maxProducts !== undefined ? { $lte: query.maxProducts } : {}),
          },
        },
      });
    }

    pipeline.push(
      { $sort: { [sortField]: direction, _id: direction } },
      {
        $facet: {
          items: [
            { $skip: (query.page - 1) * query.limit },
            { $limit: query.limit },
          ],
          total: [{ $count: 'count' }],
        },
      },
    );

    const [result] = await this.model.aggregate<{
      items: Array<Record<string, any>>;
      total: Array<{ count: number }>;
    }>(pipeline).exec();

    const items = (result?.items ?? []).map((document) => ({
      seller: this.restore(this.model.hydrate(document) as SellerDocument),
      productsCount: Number(document.productsCount ?? 0),
    }));
    const total = result?.total[0]?.count ?? 0;

    return {
      items,
      total,
      page: query.page,
      limit: query.limit,
      pages: Math.ceil(total / query.limit),
    };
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
