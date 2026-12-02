import { ObjectId } from 'bson';
import { AggregateRoot } from '../../../../Shared/Domain/AggregateRoot.js';
import { MasterProductStatus } from '../Enums/MasterProductStatus.enum.js';
import {
    CreateMasterProductProps,
    RestoreMasterProductProps,
    UpdateMasterProductDetailsProps,
} from './MasterProduct.props.js';

class MasterProduct extends AggregateRoot {
    private constructor(
        private readonly id: ObjectId,
        private title: string,
        private description: string,
        private categoryId: string,
        private brand: string | null,
        private model: string | null,
        private status: MasterProductStatus,
        private readonly createdBy: RestoreMasterProductProps['createdBy'],
        private readonly createdAt: Date,
        private updatedAt: Date,
    ) {
        super();
    }

    static create(props: CreateMasterProductProps): MasterProduct {
        const creatorId = props.createdBy.actorId.trim();
        if (!creatorId) throw new Error('Master product creator is required');
        if (props.createdBy.role !== 'ADMIN' && props.createdBy.role !== 'DEVELOPER') {
            throw new Error('Only ADMIN or DEVELOPER can create a master product');
        }

        const now = new Date();
        return new MasterProduct(
            new ObjectId(),
            this.normalizeRequired(props.title, 'title', 200),
            this.normalizeDescription(props.description),
            this.normalizeRequired(props.categoryId, 'categoryId', 128),
            this.normalizeOptional(props.brand, 120),
            this.normalizeOptional(props.model, 120),
            MasterProductStatus.ACTIVE,
            { actorId: creatorId, role: props.createdBy.role },
            now,
            now,
        );
    }

    static restore(props: RestoreMasterProductProps): MasterProduct {
        if (!ObjectId.isValid(props.id)) throw new Error('Invalid master product id');
        return new MasterProduct(
            new ObjectId(props.id),
            this.normalizeRequired(props.title, 'title', 200),
            this.normalizeDescription(props.description),
            this.normalizeRequired(props.categoryId, 'categoryId', 128),
            this.normalizeOptional(props.brand, 120),
            this.normalizeOptional(props.model, 120),
            props.status,
            { ...props.createdBy },
            props.createdAt,
            props.updatedAt,
        );
    }

    updateDetails(props: UpdateMasterProductDetailsProps): void {
        const title = MasterProduct.normalizeRequired(props.title, 'title', 200);
        const description = MasterProduct.normalizeDescription(props.description);
        const categoryId = MasterProduct.normalizeRequired(props.categoryId, 'categoryId', 128);
        const brand = MasterProduct.normalizeOptional(props.brand, 120);
        const model = MasterProduct.normalizeOptional(props.model, 120);

        if (
            this.title === title &&
            this.description === description &&
            this.categoryId === categoryId &&
            this.brand === brand &&
            this.model === model
        ) return;

        this.title = title;
        this.description = description;
        this.categoryId = categoryId;
        this.brand = brand;
        this.model = model;
        this.touch();
    }

    archive(): void {
        if (this.status === MasterProductStatus.ARCHIVED) return;
        this.status = MasterProductStatus.ARCHIVED;
        this.touch();
    }

    reactivate(): void {
        if (this.status === MasterProductStatus.ACTIVE) return;
        this.status = MasterProductStatus.ACTIVE;
        this.touch();
    }

    private static normalizeRequired(value: string, field: string, maxLength: number): string {
        const normalized = value?.trim();
        if (!normalized) throw new Error(`Master product ${field} is required`);
        if (normalized.length > maxLength) {
            throw new Error(`Master product ${field} must not exceed ${maxLength} characters`);
        }
        return normalized;
    }

    private static normalizeDescription(value: string): string {
        const normalized = value?.trim() ?? '';
        if (normalized.length > 10000) {
            throw new Error('Master product description must not exceed 10000 characters');
        }
        return normalized;
    }

    private static normalizeOptional(value: string | null | undefined, maxLength: number): string | null {
        const normalized = value?.trim() ?? '';
        if (!normalized) return null;
        if (normalized.length > maxLength) {
            throw new Error(`Master product field must not exceed ${maxLength} characters`);
        }
        return normalized;
    }

    private touch(): void {
        this.updatedAt = new Date();
    }

    getId(): string { return this.id.toHexString(); }
    getTitle(): string { return this.title; }
    getDescription(): string { return this.description; }
    getCategoryId(): string { return this.categoryId; }
    getBrand(): string | null { return this.brand; }
    getModel(): string | null { return this.model; }
    getStatus(): MasterProductStatus { return this.status; }
    getCreatedBy(): RestoreMasterProductProps['createdBy'] { return { ...this.createdBy }; }
    getCreatedAt(): Date { return this.createdAt; }
    getUpdatedAt(): Date { return this.updatedAt; }
}

export { MasterProduct };
