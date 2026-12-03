import { ObjectId } from 'bson';
import { MasterProductException, MasterProductErrorReason } from '../Exceptions/MasterProduct.exception.js';
import { MasterProductTagSlug } from '../ValueObjects/MasterProductTagSlug.value-object.js';

export interface CreateMasterProductTagProps {
    name: string;
    slug?: string;
    description?: string;
    color?: string | null;
    group?: string;
    createdBy: string;
}

export interface RestoreMasterProductTagProps {
    id: string;
    name: string;
    slug: string;
    description: string;
    color: string | null;
    group: string;
    isActive: boolean;
    createdBy: string;
    createdAt: Date;
    updatedAt: Date;
}

export class MasterProductTag {
    private constructor(
        private readonly id: ObjectId,
        private name: string,
        private slug: MasterProductTagSlug,
        private description: string,
        private color: string | null,
        private group: string,
        private isActive: boolean,
        private readonly createdBy: string,
        private readonly createdAt: Date,
        private updatedAt: Date,
    ) {}

    static create(props: CreateMasterProductTagProps): MasterProductTag {
        const now = new Date();
        return new MasterProductTag(
            new ObjectId(),
            this.normalizeName(props.name),
            MasterProductTagSlug.create(props.slug || props.name),
            this.normalizeDescription(props.description ?? ''),
            this.normalizeColor(props.color),
            this.normalizeGroup(props.group || 'general'),
            true,
            this.normalizeRequired(props.createdBy),
            now,
            now,
        );
    }

    static restore(props: RestoreMasterProductTagProps): MasterProductTag {
        if (!ObjectId.isValid(props.id)) throw MasterProductException.ex(MasterProductErrorReason.INVALID_ID);
        return new MasterProductTag(
            new ObjectId(props.id),
            this.normalizeName(props.name),
            MasterProductTagSlug.create(props.slug),
            this.normalizeDescription(props.description),
            this.normalizeColor(props.color),
            this.normalizeGroup(props.group),
            props.isActive,
            this.normalizeRequired(props.createdBy),
            props.createdAt,
            props.updatedAt,
        );
    }

    update(props: { name?: string; slug?: string; description?: string; color?: string | null; group?: string; isActive?: boolean }): void {
        if (props.name !== undefined) this.name = MasterProductTag.normalizeName(props.name);
        if (props.slug !== undefined) this.slug = MasterProductTagSlug.create(props.slug);
        if (props.description !== undefined) this.description = MasterProductTag.normalizeDescription(props.description);
        if (props.color !== undefined) this.color = MasterProductTag.normalizeColor(props.color);
        if (props.group !== undefined) this.group = MasterProductTag.normalizeGroup(props.group);
        if (props.isActive !== undefined) this.isActive = props.isActive;
        this.updatedAt = new Date();
    }

    private static normalizeRequired(value: string): string {
        const normalized = value?.trim();
        if (!normalized || normalized.length > 128) throw MasterProductException.ex(MasterProductErrorReason.INVALID_TAG, 'required field');
        return normalized;
    }

    private static normalizeName(value: string): string {
        const normalized = value?.trim();
        if (!normalized || normalized.length > 80) throw MasterProductException.ex(MasterProductErrorReason.INVALID_TAG, 'name');
        return normalized;
    }

    private static normalizeGroup(value: string): string {
        const normalized = MasterProductTagSlug.create(value).value;
        if (normalized.length > 64) throw MasterProductException.ex(MasterProductErrorReason.INVALID_TAG, 'group');
        return normalized;
    }

    private static normalizeDescription(value: string): string {
        const normalized = value?.trim() ?? '';
        if (normalized.length > 500) throw MasterProductException.ex(MasterProductErrorReason.INVALID_TAG, 'description');
        return normalized;
    }

    private static normalizeColor(value?: string | null): string | null {
        if (value == null || value === '') return null;
        const normalized = value.trim();
        if (!/^#[0-9a-fA-F]{6}$/.test(normalized)) throw MasterProductException.ex(MasterProductErrorReason.INVALID_TAG, 'color');
        return normalized.toLowerCase();
    }

    getId(): string { return this.id.toHexString(); }
    getName(): string { return this.name; }
    getSlug(): string { return this.slug.value; }
    getDescription(): string { return this.description; }
    getColor(): string | null { return this.color; }
    getGroup(): string { return this.group; }
    getIsActive(): boolean { return this.isActive; }
    getCreatedBy(): string { return this.createdBy; }
    getCreatedAt(): Date { return this.createdAt; }
    getUpdatedAt(): Date { return this.updatedAt; }
}
