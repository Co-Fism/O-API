import { ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MasterProduct } from '../../Domain/Entities/MasterProduct.entity.js';
import {
    CreateMasterProductProps,
    UpdateMasterProductDetailsProps,
} from '../../Domain/Entities/MasterProduct.props.js';
import { IMasterProductRepository } from '../../Domain/Repositories/MasterProduct.repository.interface.js';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';
import { MasterProductCreatorRole } from '../../Domain/Enums/MasterProductCreatorRole.enum.js';
import { IMasterProductDeletionPolicy, MASTER_PRODUCT_DELETION_POLICY } from '../Ports/MasterProductDeletionPolicy.interface.js';
import { AdminLevel } from '../../../User/Domain/Enums/AdminLevel.enum.js';
import { UserRole } from '../../../User/Domain/Enums/Role.enum.js';
import { MasterProductDeletedEvent } from '../../Domain/Events/MasterProductDeleted.event.js';
import { MasterProductException, MasterProductErrorReason } from '../../Domain/Exceptions/MasterProduct.exception.js';

export interface MasterProductActor {
    id: string;
    role: UserRole;
    adminLevel?: AdminLevel | null;
}

@Injectable()
export class MasterProductApplicationService {
    constructor(
        @Inject('IMasterProductRepository')
        private readonly repository: IMasterProductRepository,
        private readonly eventEmitter: EventEmitter2,
        @Optional()
        @Inject(MASTER_PRODUCT_DELETION_POLICY)
        private readonly deletionPolicy?: IMasterProductDeletionPolicy,
    ) {}

    async create(input: Omit<CreateMasterProductProps, 'createdBy'>, actor: MasterProductActor): Promise<MasterProduct> {
        this.assertCatalogManager(actor);
        const creatorRole = actor.role === UserRole.DEVELOPER
            ? MasterProductCreatorRole.DEVELOPER
            : MasterProductCreatorRole.ADMIN;
        const product = MasterProduct.create({ ...input, createdBy: { actorId: actor.id, role: creatorRole } });
        await this.repository.save(product);
        this.publishEvents(product);
        return product;
    }

    async findById(id: string): Promise<MasterProduct> {
        const product = await this.repository.findById(id);
        if (!product) throw new NotFoundException('Master product not found');
        return product;
    }

    async update(
        id: string,
        input: UpdateMasterProductDetailsProps,
        actor: MasterProductActor,
    ): Promise<MasterProduct> {
        this.assertCatalogManager(actor);
        const product = await this.findById(id);
        product.updateDetails(input);
        await this.repository.save(product);
        this.publishEvents(product);
        return product;
    }

    async changeStatus(id: string, status: MasterProductStatus, actor: MasterProductActor): Promise<MasterProduct> {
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
        return product;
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

    private publishEvents(product: MasterProduct): void {
        for (const event of product.getDomainEvents()) {
            this.eventEmitter.emit(event.constructor.name, event);
        }
        product.clearEvents();
    }

    private assertCatalogManager(actor: MasterProductActor): void {
        if (actor.role !== UserRole.ADMIN && actor.role !== UserRole.DEVELOPER) {
            throw new ForbiddenException('Only admins and developers can manage master products');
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
