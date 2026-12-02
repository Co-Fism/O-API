import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AdminLevel } from '../../../User/Domain/Enums/AdminLevel.enum.js';
import { UserRole } from '../../../User/Domain/Enums/Role.enum.js';
import { MasterProductSchema } from '../../Infrastructure/Schemas/MasterProduct.schema.js';
import { MasterProductTagSchema } from '../../Infrastructure/Schemas/MasterProductTag.schema.js';

export interface MasterProductTagActor {
    id: string;
    role: UserRole;
    adminLevel?: AdminLevel | null;
}

export interface MasterProductTagQuery {
    page: number;
    limit: number;
    q?: string;
    group?: string;
    isActive?: boolean;
}

@Injectable()
export class MasterProductTagApplicationService {
    constructor(
        @InjectModel(MasterProductTagSchema.name)
        private readonly tagModel: Model<MasterProductTagSchema>,
        @InjectModel(MasterProductSchema.name)
        private readonly productModel: Model<MasterProductSchema>,
    ) {}

    async create(input: { name: string; slug?: string; description?: string; color?: string | null; group?: string }, actor: MasterProductTagActor) {
        this.assertAccess(actor);
        const name = input.name.trim();
        const slug = this.slugify(input.slug || name);
        try {
            const tag = await this.tagModel.create({
                name,
                slug,
                description: input.description?.trim() ?? '',
                color: input.color ?? null,
                group: this.slugify(input.group || 'general'),
                isActive: true,
                createdBy: actor.id,
            });
            return this.toResponse(tag);
        } catch (error) {
            if ((error as { code?: number }).code === 11000) throw new ConflictException('A tag with this slug already exists');
            throw error;
        }
    }

    async findMany(query: MasterProductTagQuery, actor: MasterProductTagActor) {
        this.assertAccess(actor);
        const filter: Record<string, unknown> = {};
        if (query.group) filter.group = this.slugify(query.group);
        if (query.isActive !== undefined) filter.isActive = query.isActive;
        if (query.q?.trim()) filter.$text = { $search: query.q.trim() };
        const [items, total] = await Promise.all([
            this.tagModel.find(filter).sort({ group: 1, name: 1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean().exec(),
            this.tagModel.countDocuments(filter).exec(),
        ]);
        return { items: items.map((tag) => this.toResponse(tag)), total, page: query.page, limit: query.limit, pages: Math.ceil(total / query.limit) };
    }

    async update(id: string, input: { name?: string; slug?: string; description?: string; color?: string | null; group?: string; isActive?: boolean }, actor: MasterProductTagActor) {
        this.assertAccess(actor);
        const update: Record<string, unknown> = { ...input };
        if (input.name !== undefined) update.name = input.name.trim();
        if (input.slug !== undefined) update.slug = this.slugify(input.slug);
        if (input.group !== undefined) update.group = this.slugify(input.group);
        if (input.description !== undefined) update.description = input.description.trim();
        try {
            const tag = await this.tagModel.findByIdAndUpdate(id, { $set: update }, { new: true, runValidators: true }).lean().exec();
            if (!tag) throw new NotFoundException('Master product tag not found');
            return this.toResponse(tag);
        } catch (error) {
            if ((error as { code?: number }).code === 11000) throw new ConflictException('A tag with this slug already exists');
            throw error;
        }
    }

    async delete(id: string, actor: MasterProductTagActor): Promise<void> {
        this.assertAccess(actor);
        const tag = await this.tagModel.findById(id).lean().exec();
        if (!tag) throw new NotFoundException('Master product tag not found');
        const usageCount = await this.productModel.countDocuments({ tagIds: id }).exec();
        if (usageCount > 0) {
            throw new ConflictException(`Tag is assigned to ${usageCount} master product(s). Deactivate it instead of deleting it.`);
        }
        await this.tagModel.deleteOne({ _id: id }).exec();
    }

    async assertActiveTagIds(ids: string[] = []): Promise<void> {
        const uniqueIds = [...new Set(ids)];
        if (!uniqueIds.length) return;
        if (uniqueIds.some((id) => !/^[a-f\\d]{24}$/i.test(id))) {
            throw new ConflictException('One or more tagIds are malformed');
        }
        const validCount = await this.tagModel.countDocuments({ _id: { $in: uniqueIds }, isActive: true }).exec();
        if (validCount !== uniqueIds.length) throw new ConflictException('One or more tagIds are invalid or inactive');
    }

    private assertAccess(actor: MasterProductTagActor): void {
        const isDeveloper = actor.role === UserRole.DEVELOPER;
        const isEligibleAdmin = actor.role === UserRole.ADMIN
            && !!actor.adminLevel
            && actor.adminLevel !== AdminLevel.TRAINEE;
        if (!isDeveloper && !isEligibleAdmin) {
            throw new ForbiddenException('Tag management requires an admin above TRAINEE level or a developer');
        }
    }

    private slugify(value: string): string {
        const slug = value.trim().toLowerCase()
            .normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        if (!slug) throw new ConflictException('Tag slug cannot be empty');
        return slug;
    }

    private toResponse(tag: any) {
        return {
            id: tag._id.toString(),
            name: tag.name,
            slug: tag.slug,
            description: tag.description,
            color: tag.color,
            group: tag.group,
            isActive: tag.isActive,
            createdAt: tag.createdAt,
            updatedAt: tag.updatedAt,
        };
    }
}
