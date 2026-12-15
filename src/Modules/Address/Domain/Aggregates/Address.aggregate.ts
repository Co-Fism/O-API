import { randomUUID } from 'node:crypto';
import { AggregateRoot } from '../../../../Shared/Domain/AggregateRoot.js';
import { AddressDomainEvent, createAddressDomainEvent } from '../Events/AddressDomainEvent.js';
import { BuyerIdentity } from '../ValueObjects/BuyerIdentity.vo.js';
import { RecipientIdentity } from '../ValueObjects/RecipientIdentity.vo.js';
import { AddressLocation } from '../ValueObjects/AddressLocation.vo.js';
import { AddressDetails } from '../ValueObjects/AddressDetails.vo.js';
import { CountryPostalCode } from '../ValueObjects/CountryPostalCode.vo.js';
import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

export interface AddressAggregateSnapshot {
  id: string;
  ownerUserId: string;
  label: string;
  location: AddressLocation;
  details: AddressDetails;
  postalCode?: CountryPostalCode;
  buyer: BuyerIdentity;
  recipient: RecipientIdentity;
  isDefault: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date;
}

export interface CreateAddressAggregateProps {
  ownerUserId: string;
  label: string;
  location: AddressLocation;
  details: AddressDetails;
  postalCode?: CountryPostalCode;
  buyer: BuyerIdentity;
  recipient: RecipientIdentity;
  isDefault?: boolean;
}

export interface UpdateAddressAggregateProps {
  label?: string;
  location?: AddressLocation;
  details?: AddressDetails;
  postalCode?: CountryPostalCode | null;
  buyer?: BuyerIdentity;
  recipient?: RecipientIdentity;
}

/**
 * Address aggregate owns a saved delivery destination and recipient snapshot.
 * It does not own account/customer lifecycle, order snapshots, or PCC policy.
 */
export class AddressAggregate extends AggregateRoot {
  private constructor(
    private readonly id: string,
    private readonly ownerUserId: string,
    private label: string,
    private location: AddressLocation,
    private details: AddressDetails,
    private postalCode: CountryPostalCode | undefined,
    private buyer: BuyerIdentity,
    private recipient: RecipientIdentity,
    private isDefault: boolean,
    private version: number,
    private readonly createdAt: Date,
    private updatedAt: Date,
    private deletedAt?: Date,
  ) {
    super();
  }

  static create(props: CreateAddressAggregateProps, now = new Date()): AddressAggregate {
    this.validateOwner(props.ownerUserId);
    const label = this.normalizeLabel(props.label);
    if (!Number.isFinite(now.getTime())) throw new InvalidAddressValueException('createdAt', 'must be a valid date');
    const aggregate = new AddressAggregate(
      randomUUID(), props.ownerUserId, label, props.location, props.details,
      props.postalCode, props.buyer, props.recipient, props.isDefault ?? false,
      0, new Date(now), new Date(now),
    );
    aggregate.raise('Address.Created', now);
    return aggregate;
  }

  /** Reconstitution never emits domain events. The persistence mapper must validate its source. */
  static restore(snapshot: AddressAggregateSnapshot): AddressAggregate {
    this.validateOwner(snapshot.ownerUserId);
    this.normalizeLabel(snapshot.label);
    if (!snapshot.id.trim() || !Number.isSafeInteger(snapshot.version) || snapshot.version < 1 ||
        !Number.isFinite(snapshot.createdAt.getTime()) || !Number.isFinite(snapshot.updatedAt.getTime()) ||
        (snapshot.deletedAt !== undefined && !Number.isFinite(snapshot.deletedAt.getTime()))) {
      throw new InvalidAddressValueException('snapshot', 'contains invalid aggregate metadata');
    }
    return new AddressAggregate(
      snapshot.id, snapshot.ownerUserId, snapshot.label, snapshot.location, snapshot.details,
      snapshot.postalCode, snapshot.buyer, snapshot.recipient, snapshot.isDefault,
      snapshot.version, new Date(snapshot.createdAt), new Date(snapshot.updatedAt),
      snapshot.deletedAt ? new Date(snapshot.deletedAt) : undefined,
    );
  }

  update(props: UpdateAddressAggregateProps, now = new Date()): void {
    this.assertActive();
    const changed: string[] = [];
    if (props.label !== undefined) {
      const next = AddressAggregate.normalizeLabel(props.label);
      if (next !== this.label) { this.label = next; changed.push('label'); }
    }
    if (props.location !== undefined && props.location !== this.location) {
      this.location = props.location; changed.push('location');
    }
    if (props.details !== undefined && props.details !== this.details) {
      this.details = props.details; changed.push('details');
    }
    if (Object.prototype.hasOwnProperty.call(props, 'postalCode')) {
      const next = props.postalCode ?? undefined;
      if (next !== this.postalCode) { this.postalCode = next; changed.push('postalCode'); }
    }
    if (props.buyer !== undefined && props.buyer !== this.buyer) {
      this.buyer = props.buyer; changed.push('buyer');
    }
    if (props.recipient !== undefined && props.recipient !== this.recipient) {
      this.recipient = props.recipient; changed.push('recipient');
    }
    if (changed.length === 0) return;
    this.touch(now);
    this.raise('Address.Updated', now, { changedFields: changed });
  }

  markAsDefault(now = new Date()): void {
    this.assertActive();
    if (this.isDefault) return;
    this.isDefault = true;
    this.touch(now);
    this.raise('Address.DefaultChanged', now, { isDefault: true });
  }

  unmarkAsDefault(now = new Date()): void {
    this.assertActive();
    if (!this.isDefault) return;
    this.isDefault = false;
    this.touch(now);
    this.raise('Address.DefaultChanged', now, { isDefault: false });
  }

  delete(now = new Date()): void {
    this.assertActive();
    if (!Number.isFinite(now.getTime())) throw new InvalidAddressValueException('deletedAt', 'must be a valid date');
    this.deletedAt = new Date(now);
    this.touch(now);
    this.raise('Address.Deleted', now);
  }

  private raise(eventName: AddressDomainEvent['eventName'], now: Date, extra: Record<string, string | boolean | string[]> = {}): void {
    this.version += 1;
    this.addEvent(createAddressDomainEvent({
      eventName,
      aggregateId: this.id,
      aggregateVersion: this.version,
      occurredAt: now,
      payload: extra,
    }));
  }

  private touch(now: Date): void {
    if (!Number.isFinite(now.getTime())) throw new InvalidAddressValueException('updatedAt', 'must be a valid date');
    this.updatedAt = new Date(now);
  }

  private assertActive(): void {
    if (this.deletedAt) throw new InvalidAddressValueException('address', 'is deleted');
  }

  private static validateOwner(ownerUserId: string): void {
    if (typeof ownerUserId !== 'string' || !ownerUserId.trim() || ownerUserId.length > 128 ||
        /[\u0000-\u001F\u007F]/u.test(ownerUserId)) {
      throw new InvalidAddressValueException('ownerUserId', 'must contain 1-128 printable characters');
    }
  }

  private static normalizeLabel(value: string): string {
    if (typeof value !== 'string') throw new InvalidAddressValueException('label', 'must be a string');
    const normalized = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
    if (!normalized || normalized.length > 80 || /[\u0000-\u001F\u007F]/u.test(value)) {
      throw new InvalidAddressValueException('label', 'must contain 1-80 printable characters');
    }
    return normalized;
  }

  getId(): string { return this.id; }
  getOwnerUserId(): string { return this.ownerUserId; }
  getLabel(): string { return this.label; }
  getLocation(): AddressLocation { return this.location; }
  getDetails(): AddressDetails { return this.details; }
  getPostalCode(): string | undefined { return this.postalCode?.getValue(); }
  getBuyer(): BuyerIdentity { return this.buyer; }
  getRecipient(): RecipientIdentity { return this.recipient; }
  getIsDefault(): boolean { return this.isDefault; }
  getVersion(): number { return this.version; }
  getCreatedAt(): Date { return new Date(this.createdAt); }
  getUpdatedAt(): Date { return new Date(this.updatedAt); }
  getDeletedAt(): Date | undefined { return this.deletedAt ? new Date(this.deletedAt) : undefined; }
  isDeleted(): boolean { return this.deletedAt !== undefined; }
  getAddressEvents(): readonly AddressDomainEvent[] {
    return this.getDomainEvents() as AddressDomainEvent[];
  }
}
