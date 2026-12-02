import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { IMasterProductTagRepository, MasterProductTagQuery } from '../../Domain/Repositories/MasterProductTag.repository.interface.js';
import { MasterProductTag } from '../../Domain/Entities/MasterProductTag.entity.js';
import { AdminLevel } from '../../../User/Domain/Enums/AdminLevel.enum.js';
import { UserRole } from '../../../User/Domain/Enums/Role.enum.js';

export interface MasterProductTagActor {
    id: string;
    role: UserRole;
    adminLevel?: AdminLevel | null;
}

@Injectable()
export class MasterProductTagApplicationService {
    constructor(
        @Inject('IMasterProductTagRepository')
        private readonly repository: IMasterProductTagRepository,
    ) {}

    async create(input: { name: string; slug?: string; description?: string; color?: string | null; group?: string }, actor: MasterProductTagActor) {
        this.assertAccess(actor);
        const tag = MasterProductTag.create({ ...input, createdBy: actor.id });
        try {
            await this.repository.save(tag);
        } catch (error) {
            if ((error as { code?: number }).code === 11000) throw new ConflictException('A tag with this slug already exists');
            throw error;
        }
        return this.toResponse(tag);
    }

    async findMany(query: MasterProductTagQuery, actor: MasterProductTagActor) {
        this.assertAccess(actor);
        const result = await this.repository.findMany(query);
        return { ...result, items: result.items.map((tag) => this.toResponse(tag)) };
    }

    async update(id: string, input: { name?: string; slug?: string; description?: string; color?: string | null; group?: string; isActive?: boolean }, actor: MasterProductTagActor) {
        this.assertAccess(actor);
        const tag = await this.repository.findById(id);
        if (!tag) throw new NotFoundException('Master product tag not found');
        tag.update(input);
        try {
            await this.repository.save(tag);
        } catch (error) {
            if ((error as { code?: number }).code === 11000) throw new ConflictException('A tag with this slug already exists');
            throw error;
        }
        return this.toResponse(tag);
    }

    async delete(id: string, actor: MasterProductTagActor): Promise<void> {
        this.assertAccess(actor);
        const tag = await this.repository.findById(id);
        if (!tag) throw new NotFoundException('Master product tag not found');
        const usageCount = await this.repository.countProductsUsingTag(id);
        if (usageCount > 0) {
            throw new ConflictException(`Tag is assigned to ${usageCount} master product(s). Deactivate it instead of deleting it.`);
        }
        await this.repository.deleteById(id);
    }

    async assertActiveTagIds(ids: string[] = []): Promise<void> {
        const uniqueIds = [...new Set(ids)];
        if (!uniqueIds.length) return;
        if (uniqueIds.some((id) => !/^[a-f\d]{24}$/i.test(id))) {
            throw new ConflictException('One or more tagIds are malformed');
        }
        const validCount = await this.repository.countActiveByIds(uniqueIds);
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

    private toResponse(tag: MasterProductTag) {
        return {
            id: tag.getId(),
            name: tag.getName(),
            slug: tag.getSlug(),
            description: tag.getDescription(),
            color: tag.getColor(),
            group: tag.getGroup(),
            isActive: tag.getIsActive(),
            createdBy: tag.getCreatedBy(),
            createdAt: tag.getCreatedAt(),
            updatedAt: tag.getUpdatedAt(),
        };
    }
}
