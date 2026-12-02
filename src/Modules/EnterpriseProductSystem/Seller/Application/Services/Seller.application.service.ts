import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException,
} from '@nestjs/common';

import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { Seller } from '../../Domain/Entities/Seller.entity.js';
import {
  SellerStatus, SellerVerificationStatus,
} from '../../Domain/Enums/SellerStatus.enum.js';
import {
  ISellerRepository, SellerListQuery,
} from '../../Domain/Repositories/Seller.repository.interface.js';
import { SellerTagSource } from '../../Domain/Enums/SellerTagSource.enum.js';

export interface SellerActor {
  id: string;
  role: UserRole;
}

export interface CreateSellerInput {
  name: string;
  slug?: string;
  description?: string;
  logoUrl?: string | null;
  coverUrl?: string | null;
  websiteUrl?: string | null;
  supportEmail?: string | null;
  supportPhone?: string | null;
  address?: Record<string, unknown>;
}

export type UpdateSellerInput = Partial<CreateSellerInput>;

const PUBLIC_FIELDS = [
  'id', 'name', 'slug', 'description', 'logoUrl', 'coverUrl',
  'websiteUrl', 'address', 'rating', 'metrics', 'tags', 'createdAt',
  'updatedAt', 'productsCount',
] as const;

@Injectable()
export class SellerApplicationService {
  constructor(
    @Inject('ISellerRepository')
    private readonly sellerRepository: ISellerRepository,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async create(input: CreateSellerInput, actor: SellerActor) {
    this.assertCanCreate(actor);
    const seller = Seller.create({ ...input, ownerUserId: actor.id });
    const existing = await this.sellerRepository.findBySlug(seller.toJSON().slug);
    if (existing) throw new ConflictException('Slug already exists');
    await this.sellerRepository.save(seller);
    return seller.toJSON();
  }

  async get(sellerId: string, actor: SellerActor) {
    const seller = await this.findOrFail(sellerId);
    this.assertCanAccess(seller, actor);
    return seller.toJSON();
  }

  async list(actor: SellerActor, query: SellerListQuery) {
    this.validateListQuery(query);
    const ownerUserId = actor.role === UserRole.SELLER ? actor.id : undefined;
    const result = await this.sellerRepository.findMany(query, ownerUserId);
    return this.toListResponse(result, query, false);
  }

  async getPublic(sellerIdOrSlug: string) {
    const seller = /^[a-f\\d]{24}$/i.test(sellerIdOrSlug)
      ? await this.sellerRepository.findPublicById(sellerIdOrSlug)
      : await this.sellerRepository.findPublicBySlug(sellerIdOrSlug);
    if (!seller) throw new NotFoundException('Seller not found');
    return this.toPublicProfile(seller);
  }

  async listPublic(query: SellerListQuery) {
    this.validateListQuery(query);
    const result = await this.sellerRepository.findPublicMany(query);
    return this.toListResponse(result, query, true);
  }

  async update(
    sellerId: string,
    input: UpdateSellerInput,
    actor: SellerActor,
  ) {
    const seller = await this.findOrFail(sellerId);
    this.assertCanAccess(seller, actor);
    seller.update(input);
    await this.sellerRepository.save(seller);
    return seller.toJSON();
  }

  async status(sellerId: string, status: SellerStatus, actor: SellerActor) {
    this.assertIsOperator(actor);
    const seller = await this.findOrFail(sellerId);
    seller.setStatus(status);
    await this.sellerRepository.save(seller);
    return seller.toJSON();
  }

  async assignTag(sellerId: string, key: string, label: string, actor: SellerActor) {
    this.assertCanManageTags(actor);
    const seller = await this.findOrFail(sellerId);
    const source = actor.role === UserRole.DEVELOPER ? SellerTagSource.DEVELOPER : SellerTagSource.ADMIN;
    seller.assignTag(key, label, source, actor.id);
    await this.sellerRepository.save(seller);
    this.publishEvents(seller);
    return seller.toJSON();
  }

  async removeTag(sellerId: string, key: string, actor: SellerActor) {
    this.assertCanManageTags(actor);
    const seller = await this.findOrFail(sellerId);
    seller.removeTag(key, actor.id);
    await this.sellerRepository.save(seller);
    this.publishEvents(seller);
    return seller.toJSON();
  }

  async verification(
    sellerId: string,
    status: SellerVerificationStatus,
    actor: SellerActor,
  ) {
    this.assertIsOperator(actor);
    const seller = await this.findOrFail(sellerId);
    seller.setVerification(status);
    await this.sellerRepository.save(seller);
    return seller.toJSON();
  }

  private validateListQuery(query: SellerListQuery): void {
    if (query.minRating !== undefined && query.maxRating !== undefined && query.minRating > query.maxRating) throw new BadRequestException('minRating must be <= maxRating');
    if (query.minProducts !== undefined && query.maxProducts !== undefined && query.minProducts > query.maxProducts) throw new BadRequestException('minProducts must be <= maxProducts');
    if (query.minCompletedOrders !== undefined && query.maxCompletedOrders !== undefined && query.minCompletedOrders > query.maxCompletedOrders) throw new BadRequestException('minCompletedOrders must be <= maxCompletedOrders');
    if (query.createdFrom && query.createdTo && query.createdFrom.getTime() > query.createdTo.getTime()) throw new BadRequestException('createdFrom must be <= createdTo');
  }

  private toListResponse(
    result: Awaited<ReturnType<ISellerRepository['findMany']>>,
    query: SellerListQuery,
    publicOnly: boolean,
  ) {
    const items = result.items.map(({ seller, productsCount }) => {
      const profile = publicOnly ? this.toPublicProfile(seller) : seller.toJSON();
      return { ...this.selectFields(profile, query.fields, publicOnly), productsCount };
    });
    return {
      items,
      total: result.total,
      page: result.page,
      limit: result.limit,
      pages: result.pages,
      filters: {
        applied: {
          q: query.q ?? null,
          status: query.status ?? (publicOnly ? SellerStatus.ACTIVE : null),
          verificationStatus: query.verificationStatus ?? null,
          minRating: query.minRating ?? null,
          maxRating: query.maxRating ?? null,
          minProducts: query.minProducts ?? null,
          maxProducts: query.maxProducts ?? null,
          minCompletedOrders: query.minCompletedOrders ?? null,
          maxCompletedOrders: query.maxCompletedOrders ?? null,
          tags: query.tags ?? [],
          createdFrom: query.createdFrom ?? null,
          createdTo: query.createdTo ?? null,
        },
        sort: { by: query.sortBy ?? 'createdAt', order: query.sortOrder ?? 'desc' },
        availableFields: publicOnly ? PUBLIC_FIELDS : undefined,
      },
    };
  }

  private selectFields(
    value: Record<string, any>,
    fields: string[] | undefined,
    publicOnly: boolean,
  ): Record<string, unknown> {
    if (!fields?.length) return value;
    const allowed = new Set<string>(publicOnly ? PUBLIC_FIELDS : [
      ...PUBLIC_FIELDS, 'ownerUserId', 'supportEmail', 'supportPhone',
      'status', 'verificationStatus',
    ]);
    const selected = fields.filter((field) => allowed.has(field));
    if (!selected.includes('id')) selected.unshift('id');
    return Object.fromEntries(selected.map((field) => [field, value[field]]));
  }

  private toPublicProfile(seller: Seller) {
    const value = seller.toJSON();
    return {
      id: value.id,
      name: value.name,
      slug: value.slug,
      description: value.description,
      logoUrl: value.logoUrl,
      coverUrl: value.coverUrl,
      websiteUrl: value.websiteUrl,
      address: value.address,
      rating: value.rating,
      metrics: value.metrics,
      tags: value.tags,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
    };
  }

  private async findOrFail(sellerId: string): Promise<Seller> {
    const seller = await this.sellerRepository.findById(sellerId);
    if (!seller) throw new NotFoundException('Seller not found');
    return seller;
  }

  private assertCanCreate(actor: SellerActor): void {
    const allowedRoles = [UserRole.SELLER, UserRole.ADMIN, UserRole.DEVELOPER];
    if (!allowedRoles.includes(actor.role)) throw new ForbiddenException();
  }

  private assertCanAccess(seller: Seller, actor: SellerActor): void {
    const isPrivileged = [UserRole.ADMIN, UserRole.DEVELOPER].includes(actor.role);
    if (seller.getOwnerUserId() !== actor.id && !isPrivileged) {
      throw new NotFoundException('Seller not found');
    }
  }

  private publishEvents(seller: Seller): void {
    for (const event of seller.getDomainEvents()) {
      this.eventEmitter.emit(event.constructor.name, event);
    }
    seller.clearEvents();
  }

  private assertCanManageTags(actor: SellerActor): void {
    if (![UserRole.ADMIN, UserRole.DEVELOPER].includes(actor.role)) {
      throw new ForbiddenException('Only admins and developers can manage seller tags');
    }
  }

  private assertIsOperator(actor: SellerActor): void {
    const allowedRoles = [UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT];
    if (!allowedRoles.includes(actor.role)) throw new ForbiddenException();
  }
}
