import { MasterProduct } from '../../Domain/Entities/MasterProduct.entity.js';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';
import { MasterProductCreatorRole } from '../../Domain/Enums/MasterProductCreatorRole.enum.js';
import { MasterProductIdentifierType } from '../../Domain/Enums/MasterProductIdentifierType.enum.js';
import { MasterProductDocument } from '../Schemas/MasterProduct.schema.js';

class MasterProductMapper {
    static toDomain(doc: MasterProductDocument): MasterProduct {
        return MasterProduct.restore({
            id: doc._id.toString(),
            title: doc.title,
            description: doc.description,
            categoryId: doc.categoryId,
            brand: doc.brand ?? null,
            model: doc.model ?? null,
            series: doc.series ?? null,
            manufacturerPartNumber: doc.manufacturerPartNumber ?? null,
            tagIds: doc.tagIds ?? [],
            identifiers: (doc.identifiers ?? []).map((item) => ({
                type: item.type as MasterProductIdentifierType,
                value: item.value,
                issuer: item.issuer ?? null,
            })),
            expiresAt: doc.expiresAt ?? null,
            status: doc.status as MasterProductStatus,
            createdBy: { actorId: doc.createdByActorId, role: doc.createdByRole as MasterProductCreatorRole },
            createdAt: doc.createdAt ?? new Date(),
            updatedAt: doc.updatedAt ?? doc.createdAt ?? new Date(),
        });
    }

    static toPersistence(product: MasterProduct): Record<string, unknown> {
        const creator = product.getCreatedBy().toPrimitives();
        return {
            _id: product.getId(),
            title: product.getTitle(),
            description: product.getDescription(),
            categoryId: product.getCategoryId(),
            brand: product.getBrand(),
            brandNormalized: product.getBrand()?.toLocaleLowerCase('en') ?? null,
            model: product.getModel(),
            modelNormalized: product.getModel()?.toLocaleLowerCase('en') ?? null,
            series: product.getSeries(),
            seriesNormalized: product.getSeries()?.toLocaleLowerCase('en') ?? null,
            manufacturerPartNumber: product.getManufacturerPartNumber(),
            identifiers: product.getIdentifiers().map((identifier) => identifier.toPrimitives()),
            tagIds: product.getTagIds(),
            expiresAt: product.getExpiresAt(),
            status: product.getStatus(),
            createdByActorId: creator.actorId,
            createdByRole: creator.role,
            createdAt: product.getCreatedAt(),
            updatedAt: product.getUpdatedAt(),
        };
    }
}
export { MasterProductMapper };
