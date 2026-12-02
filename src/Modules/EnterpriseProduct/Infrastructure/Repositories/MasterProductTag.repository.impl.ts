import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { IMasterProductTagRepository, MasterProductTagQuery, MasterProductTagListResult } from '../../Domain/Repositories/MasterProductTag.repository.interface.js';
import { MasterProductTag } from '../../Domain/Entities/MasterProductTag.entity.js';
import { MasterProductTagSlug } from '../../Domain/ValueObjects/MasterProductTagSlug.value-object.js';
import { MasterProductTagSchema, MasterProductTagDocument } from '../Schemas/MasterProductTag.schema.js';
import { MasterProductSchema } from '../Schemas/MasterProduct.schema.js';
import { MasterProductTagMapper } from '../Mappers/MasterProductTag.mapper.js';

@Injectable()
export class MasterProductTagRepository implements IMasterProductTagRepository {
    constructor(
        @InjectModel(MasterProductTagSchema.name) private readonly tagModel: Model<MasterProductTagSchema>,
        @InjectModel(MasterProductSchema.name) private readonly productModel: Model<MasterProductSchema>,
    ) {}

    async findById(id: string): Promise<MasterProductTag | null> {
        if (!/^[a-f\d]{24}$/i.test(id)) return null;
        const doc = await this.tagModel.findById(id).exec();
        return doc ? MasterProductTagMapper.toDomain(doc as MasterProductTagDocument) : null;
    }

    async findMany(query: MasterProductTagQuery): Promise<MasterProductTagListResult> {
        const filter: FilterQuery<MasterProductTagSchema> = {};
        if (query.group) filter.group = MasterProductTagSlug.create(query.group).value;
        if (query.isActive !== undefined) filter.isActive = query.isActive;
        if (query.q?.trim()) filter.$text = { $search: query.q.trim() };
        const [docs, total] = await Promise.all([
            this.tagModel.find(filter).sort({ group: 1, name: 1 }).skip((query.page - 1) * query.limit).limit(query.limit).exec(),
            this.tagModel.countDocuments(filter).exec(),
        ]);
        return {
            items: docs.map((doc) => MasterProductTagMapper.toDomain(doc as MasterProductTagDocument)),
            total,
            page: query.page,
            limit: query.limit,
            pages: Math.ceil(total / query.limit),
        };
    }

    async save(tag: MasterProductTag): Promise<void> {
        await this.tagModel.replaceOne({ _id: tag.getId() }, MasterProductTagMapper.toPersistence(tag), { upsert: true, runValidators: true }).exec();
    }

    async deleteById(id: string): Promise<void> {
        await this.tagModel.deleteOne({ _id: id }).exec();
    }

    async countProductsUsingTag(id: string): Promise<number> {
        return this.productModel.countDocuments({ tagIds: id }).exec();
    }

    async countActiveByIds(ids: string[]): Promise<number> {
        return this.tagModel.countDocuments({ _id: { $in: ids }, isActive: true }).exec();
    }
}
