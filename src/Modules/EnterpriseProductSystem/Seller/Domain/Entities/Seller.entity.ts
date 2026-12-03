import { ObjectId } from 'bson';

import { AggregateRoot } from '../../../../../Shared/Domain/AggregateRoot.js';
import {
  SellerStatus,
  SellerVerificationStatus,
} from '../Enums/SellerStatus.enum.js';
import { SellerException } from '../Exceptions/Seller.exception.js';
import { SellerTag } from '../ValueObjects/SellerTag.value-object.js';
import { SellerTagSource } from '../Enums/SellerTagSource.enum.js';
import { SellerTagAssignedEvent } from '../Events/SellerTagAssigned.event.js';
import { SellerTagRemovedEvent } from '../Events/SellerTagRemoved.event.js';

interface SellerCreateProps {
  ownerUserId: string;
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

interface SellerRestoreProps extends SellerCreateProps {
  id: string;
  slug: string;
  status: SellerStatus;
  verificationStatus: SellerVerificationStatus;
  rating?: { average: number; count: number };
  tags?: Array<ReturnType<SellerTag['toPrimitives']>>;
  metrics?: {
    completedOrders: number;
    cancelledOrders: number;
    responseRate: number | null;
    onTimeFulfillmentRate: number | null;
  };
  createdAt?: Date;
  updatedAt?: Date;
}

export class Seller extends AggregateRoot {
  private constructor(
    private readonly id: ObjectId,
    private readonly ownerUserId: string,
    private name: string,
    private slug: string,
    private description: string,
    private logoUrl: string | null,
    private coverUrl: string | null,
    private websiteUrl: string | null,
    private supportEmail: string | null,
    private supportPhone: string | null,
    private address: Record<string, unknown>,
    private status: SellerStatus,
    private verificationStatus: SellerVerificationStatus,
    private rating: { average: number; count: number },
    private metrics: {
      completedOrders: number;
      cancelledOrders: number;
      responseRate: number | null;
      onTimeFulfillmentRate: number | null;
    },
    private tags: SellerTag[],
    private readonly createdAt: Date,
    private updatedAt: Date,
  ) {
    super();
  }

  static create(props: SellerCreateProps): Seller {
    const name = Seller.required(props.name, 120);
    const slug = Seller.createSlug(props.slug || name);
    const now = new Date();

    return new Seller(
      new ObjectId(),
      Seller.required(props.ownerUserId, 64),
      name,
      slug,
      (props.description || '').trim(),
      Seller.validateUrl(props.logoUrl),
      Seller.validateUrl(props.coverUrl),
      Seller.validateUrl(props.websiteUrl),
      props.supportEmail?.toLowerCase() ?? null,
      props.supportPhone ?? null,
      props.address ?? {},
      SellerStatus.PENDING_REVIEW,
      SellerVerificationStatus.UNVERIFIED,
      { average: 0, count: 0 },
      {
        completedOrders: 0,
        cancelledOrders: 0,
        responseRate: null,
        onTimeFulfillmentRate: null,
      },
      [],
      now,
      now,
    );
  }

  static restore(props: SellerRestoreProps): Seller {
    if (!ObjectId.isValid(props.id)) {
      throw new SellerException('Invalid seller id');
    }

    // Mongoose timestamps are optional in the document type. Older or
    // manually-created records may also lack them, so restore safely.
    const createdAt = props.createdAt ?? props.updatedAt ?? new Date();
    const updatedAt = props.updatedAt ?? createdAt;

    return new Seller(
      new ObjectId(props.id),
      props.ownerUserId,
      props.name,
      props.slug,
      props.description ?? '',
      props.logoUrl ?? null,
      props.coverUrl ?? null,
      props.websiteUrl ?? null,
      props.supportEmail ?? null,
      props.supportPhone ?? null,
      props.address ?? {},
      props.status,
      props.verificationStatus,
      props.rating ?? { average: 0, count: 0 },
      props.metrics ?? {
        completedOrders: 0,
        cancelledOrders: 0,
        responseRate: null,
        onTimeFulfillmentRate: null,
      },
      (props.tags ?? []).map((tag) => SellerTag.restore(tag)),
      createdAt,
      updatedAt,
    );
  }

  update(props: Partial<SellerCreateProps>): void {
    if (this.status === SellerStatus.CLOSED) {
      throw new SellerException('Closed seller cannot be changed');
    }

    if (props.name !== undefined) {
      this.name = Seller.required(props.name, 120);
    }

    if (props.slug !== undefined) {
      this.slug = Seller.createSlug(props.slug);
    }

    if (props.description !== undefined) {
      this.description = (props.description ?? '').trim();
    }

    if (props.logoUrl !== undefined) {
      this.logoUrl = Seller.validateUrl(props.logoUrl);
    }

    if (props.coverUrl !== undefined) {
      this.coverUrl = Seller.validateUrl(props.coverUrl);
    }

    if (props.websiteUrl !== undefined) {
      this.websiteUrl = Seller.validateUrl(props.websiteUrl);
    }

    if (props.supportEmail !== undefined) {
      this.supportEmail = props.supportEmail?.toLowerCase() ?? null;
    }

    if (props.supportPhone !== undefined) {
      this.supportPhone = props.supportPhone;
    }

    if (props.address !== undefined) {
      this.address = { ...props.address };
    }

    this.updatedAt = new Date();
  }

  setStatus(status: SellerStatus): void {
    if (
      this.status === SellerStatus.CLOSED ||
      status === SellerStatus.PENDING_REVIEW
    ) {
      throw new SellerException('Invalid seller status transition');
    }

    this.status = status;
    this.updatedAt = new Date();
  }

  setVerification(status: SellerVerificationStatus): void {
    this.verificationStatus = status;
    this.updatedAt = new Date();
  }

  assignTag(key: string, label: string, source: SellerTagSource, assignedBy: string): void {
    if (this.status === SellerStatus.CLOSED) {
      throw new SellerException('Closed seller cannot receive tags');
    }
    const tag = SellerTag.create({ key, label, source, assignedBy });
    if (this.tags.some((item) => item.getKey() === tag.getKey())) {
      throw new SellerException('Seller already has this tag');
    }
    this.tags.push(tag);
    this.updatedAt = new Date();
    this.addEvent(new SellerTagAssignedEvent(this.getId(), tag.toPrimitives()));
  }

  removeTag(key: string, removedBy: string): void {
    const normalizedKey = key?.trim().toLowerCase();
    const existing = this.tags.find((tag) => tag.getKey() === normalizedKey);
    if (!existing) {
      throw new SellerException('Seller tag not found');
    }
    this.tags = this.tags.filter((tag) => tag.getKey() !== normalizedKey);
    this.updatedAt = new Date();
    this.addEvent(new SellerTagRemovedEvent(this.getId(), normalizedKey, removedBy));
  }

  private static required(value: string, maxLength: number): string {
    const normalized = value?.trim();

    if (!normalized || normalized.length > maxLength) {
      throw new SellerException('Invalid required seller field');
    }

    return normalized;
  }

  private static createSlug(value: string): string {
    const slug = Seller.required(value, 120)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    if (!slug) {
      throw new SellerException('Invalid slug');
    }

    return slug;
  }

  private static validateUrl(value?: string | null): string | null {
    if (!value) {
      return null;
    }

    try {
      const url = new URL(value);

      if (!['http:', 'https:'].includes(url.protocol)) {
        throw new Error('Unsupported URL protocol');
      }

      return url.toString();
    } catch {
      throw new SellerException('Invalid URL');
    }
  }

  getId(): string {
    return this.id.toHexString();
  }

  getOwnerUserId(): string {
    return this.ownerUserId;
  }

  toJSON() {
    return {
      id: this.getId(),
      ownerUserId: this.ownerUserId,
      name: this.name,
      slug: this.slug,
      description: this.description,
      logoUrl: this.logoUrl,
      coverUrl: this.coverUrl,
      websiteUrl: this.websiteUrl,
      supportEmail: this.supportEmail,
      supportPhone: this.supportPhone,
      address: this.address,
      status: this.status,
      verificationStatus: this.verificationStatus,
      rating: this.rating,
      metrics: this.metrics,
      tags: this.tags.map((tag) => tag.toPrimitives()),
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }
}
