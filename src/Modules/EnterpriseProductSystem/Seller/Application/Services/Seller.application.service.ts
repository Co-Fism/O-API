import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ConflictException, ForbiddenException, Inject, Injectable, NotFoundException,
} from '@nestjs/common';

import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { Seller } from '../../Domain/Entities/Seller.entity.js';
import {
  SellerStatus, SellerVerificationStatus,
} from '../../Domain/Enums/SellerStatus.enum.js';
import { ISellerRepository } from '../../Domain/Repositories/Seller.repository.interface.js';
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

  async list(actor: SellerActor) {
    const ownerUserId =
      actor.role === UserRole.SELLER ? actor.id : undefined;
    const sellers = await this.sellerRepository.findMany(ownerUserId);
    return sellers.map((seller) => seller.toJSON());
  }

  async getPublic(sellerIdOrSlug: string) {
    const seller = /^[a-f\d]{24}$/i.test(sellerIdOrSlug)
      ? await this.sellerRepository.findPublicById(sellerIdOrSlug)
      : await this.sellerRepository.findPublicBySlug(sellerIdOrSlug);
    if (!seller) throw new NotFoundException('Seller not found');
    return this.toPublicProfile(seller);
  }

  async listPublic() {
    const sellers = await this.sellerRepository.findPublicMany();
    return sellers.map((seller) => this.toPublicProfile(seller));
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
    const source = actor.role === UserRole.DEVELOPER? SellerTagSource.DEVELOPER: SellerTagSource.ADMIN;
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
    };
  }

  private async findOrFail(sellerId: string): Promise<Seller> {
    const seller = await this.sellerRepository.findById(sellerId);
    if (!seller) throw new NotFoundException('Seller not found');
    return seller;
  }

  private assertCanCreate(actor: SellerActor): void {
    const allowedRoles = [
      UserRole.SELLER, UserRole.ADMIN, UserRole.DEVELOPER,
    ];
    if (!allowedRoles.includes(actor.role)) throw new ForbiddenException();
  }

  private assertCanAccess(seller: Seller, actor: SellerActor): void {
    const isPrivileged = [
      UserRole.ADMIN, UserRole.DEVELOPER,
    ].includes(actor.role);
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
    const allowedRoles = [
      UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT,
    ];
    if (!allowedRoles.includes(actor.role)) throw new ForbiddenException();
  }
}
