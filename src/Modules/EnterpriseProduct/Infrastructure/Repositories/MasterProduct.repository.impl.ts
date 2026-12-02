import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import {
    IMasterProductRepository,
    MasterProductListQuery,
    MasterProductListResult,
} from '../../Domain/Repositories/MasterProduct.repository.interface.js';
import { MasterProduct } from '../../Domain/Entities/MasterProduct.entity.js';
import { MasterProductSchema, MasterProductDocument } from '../Schemas/MasterProduct.schema.js';
import { MasterProductMapper } from '../Mappers/MasterProduct.mapper.js';

@Injectable()
export class MasterProductRepository implements IMasterProductRepository {
    constructor(
        @InjectModel(MasterProductSchema.name)
        private readonly model: Model<MasterProductSchema>,
    ) {}

    async findById(id: string): Promise<MasterProduct | null> {
        if (!/^[a-f\\d]{24}$/i.test(id)) return null;
        const document = await this.model.findById(id).exec();
        return document ? MasterProductMapper.toDomain(document as MasterProductDocument) : null;
    }

    async findMany(query: MasterProductListQuery): Promise<MasterProductListResult> {
        const filter: FilterQuery<MasterProductSchema> = {};
        if (query.categoryId) filter.categoryId = query.categoryId;
        if (query.status) filter.status = query.status;
        if (query.brand) filter.brand = new RegExp('^' + this.escapeRegex(query.brand), 'i');
        if (query.model) filter.model = new RegExp('^' + this.escapeRegex(query.model), 'i');
        if (query.series) filter.series = new RegExp('^' + this.escapeRegex(query.series), 'i');
        if (query.tagIds?.length) {
            filter.tagIds = query.tagMatch === 'all' ? { $all: query.tagIds } : { $in: query.tagIds };
        }
        if (query.createdFrom || query.createdTo) {
            filter.createdAt = {
                ...(query.createdFrom ? { $gte: query.createdFrom } : {}),
                ...(query.createdTo ? { $lte: query.createdTo } : {}),
            };
        }
        if (query.q?.trim()) filter.$text = { $search: query.q.trim() };

        const sortField = query.sortBy === 'relevance' && query.q?.trim() ? 'relevance' : (query.sortBy === 'relevance' ? 'createdAt' : query.sortBy ?? 'createdAt');
        const sortDirection = query.sortOrder === 'asc' ? 1 : -1;
        const sort: Record<string, any> = sortField === 'relevance'
            ? { score: { $meta: 'textScore' }, _id: -1 }
            : { [sortField]: sortDirection, _id: sortDirection };
        const skip = (query.page - 1) * query.limit;
        const [documents, total] = await Promise.all([
            this.model.find(filter)
                .sort(sort)
                .skip(skip)
                .limit(query.limit)
                .exec(),
            this.model.countDocuments(filter).exec(),
        ]);
        return {
            items: documents.map((document) => MasterProductMapper.toDomain(document as MasterProductDocument)),
            total,
            page: query.page,
            limit: query.limit,
            pages: Math.ceil(total / query.limit),
        };
    }

    async save(product: MasterProduct): Promise<void> {
        await this.model.replaceOne(
            { _id: product.getId() },
            MasterProductMapper.toPersistence(product),
            { upsert: true, runValidators: true },
        ).exec();
    }

    async deleteById(id: string): Promise<void> {
        await this.model.deleteOne({ _id: id }).exec();
    }

    private escapeRegex(value: string): string {
        const special = new Set(['.', '*', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\']);
        return [...value].map((character) => special.has(character) ? '\\' + character : character).join('');
    }
}
