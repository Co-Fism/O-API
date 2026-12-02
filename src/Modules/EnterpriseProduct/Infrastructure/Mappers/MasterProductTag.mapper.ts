import { MasterProductTag } from '../../Domain/Entities/MasterProductTag.entity.js';
import { MasterProductTagDocument } from '../Schemas/MasterProductTag.schema.js';

export class MasterProductTagMapper {
    static toDomain(doc: MasterProductTagDocument): MasterProductTag {
        return MasterProductTag.restore({
            id: doc._id.toString(),
            name: doc.name,
            slug: doc.slug,
            description: doc.description ?? '',
            color: doc.color ?? null,
            group: doc.group ?? 'general',
            isActive: doc.isActive ?? true,
            createdBy: doc.createdBy,
            createdAt: doc.createdAt ?? new Date(),
            updatedAt: doc.updatedAt ?? doc.createdAt ?? new Date(),
        });
    }

    static toPersistence(tag: MasterProductTag): Record<string, unknown> {
        return {
            _id: tag.getId(),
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
