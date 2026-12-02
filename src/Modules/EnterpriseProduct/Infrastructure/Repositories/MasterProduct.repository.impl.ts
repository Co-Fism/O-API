import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { IMasterProductRepository } from '../../Domain/Repositories/MasterProduct.repository.interface.js';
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
        if (!/^[a-f\d]{24}$/i.test(id)) return null;
        const document = await this.model.findById(id).exec();
        return document ? MasterProductMapper.toDomain(document as MasterProductDocument) : null;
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
}
