import { MasterProduct } from '../../Domain/Entities/MasterProduct.entity.js';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';
import { MasterProductDocument } from '../Schemas/MasterProduct.schema.js';

class MasterProductMapper {
    static toDomain(doc: MasterProductDocument): MasterProduct {
        // Older branch data may contain OUT_OF_STOCK. Inventory status now belongs to Products.
        const status = doc.status === ('OUT_OF_STOCK' as MasterProductStatus)
            ? MasterProductStatus.ACTIVE
            : doc.status as MasterProductStatus;
        return MasterProduct.restore({
            id: doc._id.toString(),
            title: doc.title,
            description: doc.description,
            categoryId: doc.categoryId,
            brand: doc.brand ?? null,
            model: doc.model ?? null,
            series: doc.series ?? null,
            manufacturerPartNumber: doc.manufacturerPartNumber ?? null,
            identifiers: (doc.identifiers ?? []).map((item) => ({
                type: item.type, value: item.value, issuer: item.issuer ?? null,
            })),
            expiresAt: doc.expiresAt ?? null,
            status,
            createdBy: { actorId: doc.createdByActorId, role: doc.createdByRole },
            createdAt: doc.createdAt ?? new Date(),
            updatedAt: doc.updatedAt ?? doc.createdAt ?? new Date(),
        });
    }

    static toPersistence(product: MasterProduct): Record<string, unknown> {
        const creator = product.getCreatedBy();
        return {
            _id: product.getId(),
            title: product.getTitle(),
            description: product.getDescription(),
            categoryId: product.getCategoryId(),
            brand: product.getBrand(),
            model: product.getModel(),
            series: product.getSeries(),
            manufacturerPartNumber: product.getManufacturerPartNumber(),
            identifiers: product.getIdentifiers(),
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
