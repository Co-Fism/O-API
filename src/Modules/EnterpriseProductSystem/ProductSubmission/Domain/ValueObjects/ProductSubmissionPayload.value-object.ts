import { ProductSubmissionException, ProductSubmissionErrorReason } from '../Exceptions/ProductSubmission.exception.js';

export interface ProductSubmissionPayloadProps {
    title: string;
    description?: string;
    categoryId?: string;
    brand?: string;
    model?: string;
    series?: string;
    manufacturerPartNumber?: string;
    identifiers?: Array<{ type: string; value: string; issuer?: string }>;
    attributes?: Record<string, unknown>;
    images?: string[];
    sellerNotes?: string;
}

/** Immutable snapshot of seller-proposed catalog fields; never a MasterProduct entity. */
export class ProductSubmissionPayload {
    private constructor(private readonly value: ProductSubmissionPayloadProps) {}

    static create(input: ProductSubmissionPayloadProps): ProductSubmissionPayload {
        const title = input.title?.trim();
        if (!title) throw ProductSubmissionException.ex(ProductSubmissionErrorReason.TITLE_REQUIRED);
        if (title.length > 200) throw ProductSubmissionException.ex(ProductSubmissionErrorReason.FIELD_TOO_LONG, 'title');

        const normalizeOptional = (value: string | undefined, field: string, max: number): string | undefined => {
            const normalized = value?.trim();
            if (!normalized) return undefined;
            if (normalized.length > max) throw ProductSubmissionException.ex(ProductSubmissionErrorReason.FIELD_TOO_LONG, field);
            return normalized;
        };

        const description = normalizeOptional(input.description, 'description', 10000);
        const categoryId = normalizeOptional(input.categoryId, 'categoryId', 128);
        const brand = normalizeOptional(input.brand, 'brand', 120);
        const model = normalizeOptional(input.model, 'model', 120);
        const series = normalizeOptional(input.series, 'series', 120);
        const manufacturerPartNumber = normalizeOptional(input.manufacturerPartNumber, 'manufacturerPartNumber', 120);
        const sellerNotes = normalizeOptional(input.sellerNotes, 'sellerNotes', 2000);
        const identifiers = (input.identifiers ?? []).map((item) => ({
            type: item.type?.trim(),
            value: item.value?.trim(),
            ...(item.issuer?.trim() ? { issuer: item.issuer.trim() } : {}),
        }));
        if (identifiers.length > 20 || identifiers.some((item) => !item.type || !item.value || item.value.length > 128)) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_IDENTIFIERS);
        }
        const images = (input.images ?? []).map((image) => image.trim()).filter(Boolean);
        if (images.length > 20 || images.some((image) => image.length > 2048)) {
            throw ProductSubmissionException.ex(ProductSubmissionErrorReason.INVALID_IMAGES);
        }

        return new ProductSubmissionPayload({
            title,
            ...(description ? { description } : {}),
            ...(categoryId ? { categoryId } : {}),
            ...(brand ? { brand } : {}),
            ...(model ? { model } : {}),
            ...(series ? { series } : {}),
            ...(manufacturerPartNumber ? { manufacturerPartNumber } : {}),
            ...(identifiers.length ? { identifiers } : {}),
            ...(input.attributes ? { attributes: { ...input.attributes } } : {}),
            ...(images.length ? { images } : {}),
            ...(sellerNotes ? { sellerNotes } : {}),
        });
    }

    toPrimitives(): ProductSubmissionPayloadProps {
        return {
            ...this.value,
            ...(this.value.identifiers ? { identifiers: this.value.identifiers.map((item) => ({ ...item })) } : {}),
            ...(this.value.attributes ? { attributes: { ...this.value.attributes } } : {}),
            ...(this.value.images ? { images: [...this.value.images] } : {}),
        };
    }
}
