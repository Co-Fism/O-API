import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MasterProduct } from '../../Domain/Entities/MasterProduct.entity.js';
import {
    CreateMasterProductProps,
    UpdateMasterProductDetailsProps,
} from '../../Domain/Entities/MasterProduct.props.js';
import {
    IMasterProductRepository,
    MasterProductListQuery,
} from '../../Domain/Repositories/MasterProduct.repository.interface.js';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';
import { MasterProductCreatorRole } from '../../Domain/Enums/MasterProductCreatorRole.enum.js';
import { IMasterProductDeletionPolicy, MASTER_PRODUCT_DELETION_POLICY } from '../Ports/MasterProductDeletionPolicy.interface.js';
import { AdminLevel } from '../../../../User/Domain/Enums/AdminLevel.enum.js';
import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { MasterProductDeletedEvent } from '../../Domain/Events/MasterProductDeleted.event.js';
import { MasterProductException, MasterProductErrorReason } from '../../Domain/Exceptions/MasterProduct.exception.js';
import { MasterProductTagApplicationService } from './MasterProductTag.application.service.js';

export interface MasterProductActor {
    id: string;
    role: UserRole;
    adminLevel?: AdminLevel | null;
}

const RESPONSE_FIELDS = [
    'id', 'title', 'description', 'categoryId', 'brand', 'model', 'series',
    'manufacturerPartNumber', 'identifiers', 'tagIds', 'expiresAt', 'status',
    'createdBy', 'createdAt', 'updatedAt',
] as const;

@Injectable()
export class MasterProductApplicationService {
    constructor(
        @Inject('IMasterProductRepository')
        private readonly repository: IMasterProductRepository,
        private readonly eventEmitter: EventEmitter2,
        private readonly tagService: MasterProductTagApplicationService,
        @Optional()
        @Inject(MASTER_PRODUCT_DELETION_POLICY)
        private readonly deletionPolicy?: IMasterProductDeletionPolicy,
    ) {}

    async create(input: Omit<CreateMasterProductProps, 'createdBy'>, actor: MasterProductActor): Promise<Record<string, unknown>> {
        this.assertCatalogManager(actor);
        await this.tagService.assertActiveTagIds(input.tagIds ?? []);
        const creatorRole = actor.role === UserRole.DEVELOPER
            ? MasterProductCreatorRole.DEVELOPER
            : MasterProductCreatorRole.ADMIN;
        const product = MasterProduct.create({ ...input, createdBy: { actorId: actor.id, role: creatorRole } });
        await this.repository.save(product);
        this.publishEvents(product);
        return this.toResponse(product);
    }

    async findById(id: string): Promise<MasterProduct> {
        const product = await this.repository.findById(id);
        if (!product) throw new NotFoundException('Master product not found');
        return product;
    }

    async getById(id: string, actor: MasterProductActor, fields?: string[]): Promise<Record<string, unknown>> {
        this.assertCatalogManager(actor);
        return this.toResponse(await this.findById(id), fields);
    }

    async findMany(query: MasterProductListQuery & { fields?: string[] }, actor: MasterProductActor) {
        this.assertCatalogManager(actor);
        if (query.createdFrom && query.createdTo && query.createdFrom.getTime() > query.createdTo.getTime()) {
            throw new BadRequestException('createdFrom must be earlier than or equal to createdTo');
        }
        if (query.sortBy === 'relevance' && !query.q?.trim()) {
            throw new BadRequestException('sortBy=relevance requires a non-empty q search term');
        }
        const result = await this.repository.findMany(query);
        return {
            ...result,
            items: result.items.map((product) => this.toResponse(product, query.fields)),
            filters: {
                applied: {
                    q: query.q ?? null,
                    categoryId: query.categoryId ?? null,
                    status: query.status ?? null,
                    brand: query.brand ?? null,
                    model: query.model ?? null,
                    series: query.series ?? null,
                    tagIds: query.tagIds ?? [],
                    tagMatch: query.tagMatch ?? 'any',
                    createdFrom: query.createdFrom ?? null,
                    createdTo: query.createdTo ?? null,
                },
                availableFields: RESPONSE_FIELDS,
            },
        };
    }

    async update(
        id: string,
        input: Partial<UpdateMasterProductDetailsProps>,
        actor: MasterProductActor,
    ): Promise<Record<string, unknown>> {
        this.assertCatalogManager(actor);
        const product = await this.findById(id);
        const merged: UpdateMasterProductDetailsProps = {
            title: input.title ?? product.getTitle(),
            description: input.description ?? product.getDescription(),
            categoryId: input.categoryId ?? product.getCategoryId(),
            brand: input.brand === undefined ? product.getBrand() : input.brand,
            model: input.model === undefined ? product.getModel() : input.model,
            series: input.series === undefined ? product.getSeries() : input.series,
            manufacturerPartNumber: input.manufacturerPartNumber === undefined
                ? product.getManufacturerPartNumber() : input.manufacturerPartNumber,
            identifiers: input.identifiers ?? product.getIdentifiers().map((item) => item.toPrimitives()),
            tagIds: input.tagIds ?? product.getTagIds(),
            expiresAt: input.expiresAt === undefined ? product.getExpiresAt() : input.expiresAt,
        };
        await this.tagService.assertActiveTagIds(merged.tagIds ?? []);
        product.updateDetails(merged);
        await this.repository.save(product);
        this.publishEvents(product);
        return this.toResponse(product);
    }

    async changeStatus(id: string, status: MasterProductStatus, actor: MasterProductActor): Promise<Record<string, unknown>> {
        this.assertCatalogManager(actor);
        const product = await this.findById(id);
        switch (status) {
            case MasterProductStatus.ACTIVE:
                product.reactivate();
                break;
            case MasterProductStatus.EXPIRED:
                product.markExpired();
                break;
            case MasterProductStatus.DISCONTINUED:
                product.discontinue();
                break;
            case MasterProductStatus.ARCHIVED:
                product.archive();
                break;
            case MasterProductStatus.OUT_OF_STOCK:
                throw MasterProductException.ex(MasterProductErrorReason.STATUS_MANAGED_BY_INVENTORY);
        }
        await this.repository.save(product);
        this.publishEvents(product);
        return this.toResponse(product);
    }

    async synchronizeInventoryStatus(id: string, aggregateStock: number): Promise<MasterProduct> {
        const product = await this.findById(id);
        product.synchronizeInventoryStatus(aggregateStock);
        await this.repository.save(product);
        this.publishEvents(product);
        return product;
    }

    async delete(id: string, actor: MasterProductActor): Promise<void> {
        this.assertDeletionAuthority(actor);
        if (!this.deletionPolicy) {
            throw new ForbiddenException('Master product deletion is disabled until the Products inventory policy is connected');
        }
        await this.findById(id);
        await this.deletionPolicy.assertCanDeleteMasterProduct(id);
        await this.repository.deleteById(id);
        this.eventEmitter.emit(MasterProductDeletedEvent.name, new MasterProductDeletedEvent(id));
    }

    private toResponse(product: MasterProduct, requestedFields?: string[]): Record<string, unknown> {
        const creator = product.getCreatedBy().toPrimitives();
        const value: Record<string, unknown> = {
            id: product.getId(),
            title: product.getTitle(),
            description: product.getDescription(),
            categoryId: product.getCategoryId(),
            brand: product.getBrand(),
            model: product.getModel(),
            series: product.getSeries(),
            manufacturerPartNumber: product.getManufacturerPartNumber(),
            identifiers: product.getIdentifiers().map((item) => item.toPrimitives()),
            tagIds: product.getTagIds(),
            expiresAt: product.getExpiresAt(),
            status: product.getStatus(),
            createdBy: creator,
            createdAt: product.getCreatedAt(),
            updatedAt: product.getUpdatedAt(),
        };
        if (!requestedFields?.length) return value;
        const allowed = new Set<string>(RESPONSE_FIELDS);
        const selected = requestedFields.filter((field) => allowed.has(field));
        if (!selected.includes('id')) selected.unshift('id');
        return Object.fromEntries(selected.map((field) => [field, value[field]]));
    }

    private publishEvents(product: MasterProduct): void {
        for (const event of product.getDomainEvents()) {
            this.eventEmitter.emit(event.constructor.name, event);
        }
        product.clearEvents();
    }

    private assertCatalogManager(actor: MasterProductActor): void {
        const isDeveloper = actor.role === UserRole.DEVELOPER;
        const isEligibleAdmin = actor.role === UserRole.ADMIN
            && !!actor.adminLevel
            && actor.adminLevel !== AdminLevel.TRAINEE;
        if (!isDeveloper && !isEligibleAdmin) {
            throw new ForbiddenException('Master Product access requires an admin above TRAINEE level or a developer');
        }
    }

    private assertDeletionAuthority(actor: MasterProductActor): void {
        const isDeveloper = actor.role === UserRole.DEVELOPER;
        const isElevatedAdmin = actor.role === UserRole.ADMIN
            && [AdminLevel.HIGH_ACCESS, AdminLevel.OWNER].includes(actor.adminLevel as AdminLevel);
        if (!isDeveloper && !isElevatedAdmin) {
            throw new ForbiddenException('Deleting master products requires a high-access admin, owner, or developer');
        }
    }
}
