import { ObjectId } from 'bson';
import { AggregateRoot } from '../../../../Shared/Domain/AggregateRoot.js';
import { MasterProductStatus } from '../Enums/MasterProductStatus.enum.js';
import { MasterProductException, MasterProductErrorReason } from '../Exceptions/MasterProduct.exception.js';
import { MasterProductInventoryStatusChangedEvent } from '../Events/MasterProductInventoryStatusChanged.event.js';
import {
    CreateMasterProductProps,
    MasterProductCreator,
    MasterProductIdentifier,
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
        private series: string | null,
        private manufacturerPartNumber: string | null,
        private identifiers: MasterProductIdentifier[],
        private expiresAt: Date | null,
        private status: MasterProductStatus,
        private readonly createdBy: MasterProductCreator,
        private readonly createdAt: Date,
        private updatedAt: Date,
    ) { super(); }

    static create(props: CreateMasterProductProps): MasterProduct {
        const creatorId = props.createdBy.actorId.trim();
        if (!creatorId) throw MasterProductException.ex(MasterProductErrorReason.CREATOR_REQUIRED);
        if (props.createdBy.role !== 'ADMIN' && props.createdBy.role !== 'DEVELOPER') {
            throw MasterProductException.ex(MasterProductErrorReason.FORBIDDEN_CREATOR);
        }
        const now = new Date();
        const product = new MasterProduct(
            new ObjectId(),
            this.normalizeRequired(props.title, 'title', 200),
            this.normalizeDescription(props.description),
            this.normalizeRequired(props.categoryId, 'categoryId', 128),
            this.normalizeOptional(props.brand, 120),
            this.normalizeOptional(props.model, 120),
            this.normalizeOptional(props.series, 120),
            this.normalizeOptional(props.manufacturerPartNumber, 120),
            this.normalizeIdentifiers(props.identifiers ?? []),
            this.normalizeDate(props.expiresAt),
            MasterProductStatus.ACTIVE,
            { actorId: creatorId, role: props.createdBy.role },
            now,
            now,
        );
        if (product.expiresAt && product.expiresAt.getTime() <= now.getTime()) {
            product.status = MasterProductStatus.EXPIRED;
        }
        return product;
    }

    static restore(props: RestoreMasterProductProps): MasterProduct {
        if (!ObjectId.isValid(props.id)) throw MasterProductException.ex(MasterProductErrorReason.INVALID_ID);
        return new MasterProduct(
            new ObjectId(props.id),
            this.normalizeRequired(props.title, 'title', 200),
            this.normalizeDescription(props.description),
            this.normalizeRequired(props.categoryId, 'categoryId', 128),
            this.normalizeOptional(props.brand, 120),
            this.normalizeOptional(props.model, 120),
            this.normalizeOptional(props.series, 120),
            this.normalizeOptional(props.manufacturerPartNumber, 120),
            this.normalizeIdentifiers(props.identifiers ?? []),
            this.normalizeDate(props.expiresAt),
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
        const series = MasterProduct.normalizeOptional(props.series, 120);
        const mpn = MasterProduct.normalizeOptional(props.manufacturerPartNumber, 120);
        const identifiers = MasterProduct.normalizeIdentifiers(props.identifiers ?? []);
        const expiresAt = MasterProduct.normalizeDate(props.expiresAt);
        if (this.status === MasterProductStatus.DISCONTINUED || this.status === MasterProductStatus.ARCHIVED) {
            throw MasterProductException.ex(MasterProductErrorReason.IMMUTABLE_LIFECYCLE);
        }
        this.title = title;
        this.description = description;
        this.categoryId = categoryId;
        this.brand = brand;
        this.model = model;
        this.series = series;
        this.manufacturerPartNumber = mpn;
        this.identifiers = identifiers;
        this.expiresAt = expiresAt;
        this.status = expiresAt && expiresAt.getTime() <= Date.now()
            ? MasterProductStatus.EXPIRED
            : this.status === MasterProductStatus.EXPIRED ? MasterProductStatus.ACTIVE : this.status;
        this.touch();
    }

    /**
     * Called only with the aggregate stock calculated by the Products domain.
     * MasterProduct never reads or mutates seller stock itself.
     */
    synchronizeInventoryStatus(aggregateStock: number): void {
        if (!Number.isSafeInteger(aggregateStock) || aggregateStock < 0) {
            throw MasterProductException.ex(MasterProductErrorReason.INVALID_AGGREGATE_STOCK);
        }
        if ([MasterProductStatus.DISCONTINUED, MasterProductStatus.ARCHIVED, MasterProductStatus.EXPIRED].includes(this.status)) return;
        const nextStatus = aggregateStock === 0
            ? MasterProductStatus.OUT_OF_STOCK
            : MasterProductStatus.ACTIVE;
        if (this.status === nextStatus) return;
        const previousStatus = this.status;
        this.status = nextStatus;
        this.touch();
        this.addEvent(new MasterProductInventoryStatusChangedEvent(
            this.getId(), previousStatus, nextStatus, aggregateStock,
        ));
    }

    markExpired(at: Date = new Date()): void {
        if ([MasterProductStatus.DISCONTINUED, MasterProductStatus.ARCHIVED].includes(this.status)) return;
        if (this.expiresAt && this.expiresAt.getTime() > at.getTime()) {
            throw MasterProductException.ex(MasterProductErrorReason.EXPIRATION_NOT_REACHED);
        }
        this.status = MasterProductStatus.EXPIRED;
        this.touch();
    }

    discontinue(): void {
        if (this.status === MasterProductStatus.ARCHIVED) throw MasterProductException.ex(MasterProductErrorReason.ARCHIVED_CANNOT_DISCONTINUE);
        if (this.status === MasterProductStatus.DISCONTINUED) return;
        this.status = MasterProductStatus.DISCONTINUED;
        this.touch();
    }

    archive(): void {
        if (this.status === MasterProductStatus.ARCHIVED) return;
        this.status = MasterProductStatus.ARCHIVED;
        this.touch();
    }

    reactivate(): void {
        if ([MasterProductStatus.DISCONTINUED, MasterProductStatus.ARCHIVED].includes(this.status)) {
            throw MasterProductException.ex(MasterProductErrorReason.REQUIRES_ADMIN_REACTIVATION);
        }
        this.status = this.expiresAt && this.expiresAt.getTime() <= Date.now()
            ? MasterProductStatus.EXPIRED
            : this.status === MasterProductStatus.OUT_OF_STOCK ? MasterProductStatus.OUT_OF_STOCK : MasterProductStatus.ACTIVE;
        this.touch();
    }

    private static normalizeRequired(value: string, field: string, maxLength: number): string {
        const normalized = value?.trim();
        if (!normalized) throw MasterProductException.ex(MasterProductErrorReason.REQUIRED_FIELD, field);
        if (normalized.length > maxLength) throw MasterProductException.ex(MasterProductErrorReason.FIELD_TOO_LONG, field);
        return normalized;
    }

    private static normalizeDescription(value: string): string {
        const normalized = value?.trim() ?? '';
        if (normalized.length > 10000) throw MasterProductException.ex(MasterProductErrorReason.DESCRIPTION_TOO_LONG);
        return normalized;
    }

    private static normalizeOptional(value: string | null | undefined, maxLength: number): string | null {
        const normalized = value?.trim() ?? '';
        if (!normalized) return null;
        if (normalized.length > maxLength) throw new Error(`Master product field must not exceed ${maxLength} characters`);
        return normalized;
    }

    private static normalizeDate(value: Date | null | undefined): Date | null {
        if (value == null) return null;
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) throw MasterProductException.ex(MasterProductErrorReason.INVALID_EXPIRATION_DATE);
        return date;
    }

    private static normalizeIdentifiers(values: MasterProductIdentifier[]): MasterProductIdentifier[] {
        const seen = new Set<string>();
        return values.map((item) => {
            const value = item.value?.trim();
            if (!value || value.length > 128) throw MasterProductException.ex(MasterProductErrorReason.INVALID_IDENTIFIER);
            const issuer = item.issuer?.trim() || null;
            const key = `${item.type}:${value.toUpperCase()}`;
            if (seen.has(key)) throw MasterProductException.ex(MasterProductErrorReason.DUPLICATE_IDENTIFIER, key);
            seen.add(key);
            return { type: item.type, value, issuer };
        });
    }

    private touch(): void { this.updatedAt = new Date(); }
    getId(): string { return this.id.toHexString(); }
    getTitle(): string { return this.title; }
    getDescription(): string { return this.description; }
    getCategoryId(): string { return this.categoryId; }
    getBrand(): string | null { return this.brand; }
    getModel(): string | null { return this.model; }
    getSeries(): string | null { return this.series; }
    getManufacturerPartNumber(): string | null { return this.manufacturerPartNumber; }
    getIdentifiers(): MasterProductIdentifier[] { return this.identifiers.map((item) => ({ ...item })); }
    getExpiresAt(): Date | null { return this.expiresAt ? new Date(this.expiresAt) : null; }
    getStatus(): MasterProductStatus { return this.status; }
    getCreatedBy(): MasterProductCreator { return { ...this.createdBy }; }
    getCreatedAt(): Date { return this.createdAt; }
    getUpdatedAt(): Date { return this.updatedAt; }
}

export { MasterProduct };
