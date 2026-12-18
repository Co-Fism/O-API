import { AddressId } from '../ValueObjects/AddressId.vo.js';
import { AggregateRoot } from '../../../../Shared/Domain/AggregateRoot.js';
import type { AddressDomainEvent } from '../Events/AddressDomainEvent.js';
import { createAddressDomainEvent } from '../Events/AddressDomainEvent.js';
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
    private readonly id: AddressId,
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
    this.assertValueObjects(props);
    AddressAggregate.assertValidDate(now, 'createdAt');
    AddressAggregate.assertPostalCountry(props.location, props.postalCode);
    if (props.isDefault !== undefined && typeof props.isDefault !== 'boolean') {
      throw new InvalidAddressValueException('isDefault', 'must be a boolean');
    }
    const aggregate = new AddressAggregate(
      AddressId.generate(), props.ownerUserId, label, props.location, props.details,
      props.postalCode, props.buyer, props.recipient, props.isDefault ?? false,
      0, new Date(now), new Date(now),
    );
    aggregate.raise('Address.Created', now, { isDefault: aggregate.isDefault });
    return aggregate;
  }

  /** Reconstitution never emits domain events. The persistence mapper must validate its source. */
  static restore(snapshot: AddressAggregateSnapshot): AddressAggregate {
    this.validateOwner(snapshot.ownerUserId);
    const normalizedLabel = this.normalizeLabel(snapshot.label);
    if (typeof snapshot.id !== 'string' || !/^[0-9a-f]{24}$/i.test(snapshot.id) ||
        !Number.isSafeInteger(snapshot.version) || snapshot.version < 1 ||
        !(snapshot.createdAt instanceof Date) || !(snapshot.updatedAt instanceof Date) ||
        !Number.isFinite(snapshot.createdAt.getTime()) || !Number.isFinite(snapshot.updatedAt.getTime()) ||
        (snapshot.deletedAt !== undefined && (!(snapshot.deletedAt instanceof Date) || !Number.isFinite(snapshot.deletedAt.getTime()))) ||
        typeof snapshot.isDefault !== 'boolean') {
      throw new InvalidAddressValueException('snapshot', 'contains invalid aggregate metadata');
    }
    this.assertValueObjects(snapshot);
    AddressAggregate.assertPostalCountry(snapshot.location, snapshot.postalCode);
    return new AddressAggregate(
      AddressId.createFromPlain(snapshot.id), snapshot.ownerUserId, normalizedLabel, snapshot.location, snapshot.details,
      snapshot.postalCode, snapshot.buyer, snapshot.recipient, snapshot.isDefault,
      snapshot.version, new Date(snapshot.createdAt), new Date(snapshot.updatedAt),
      snapshot.deletedAt ? new Date(snapshot.deletedAt) : undefined,
    );
  }

  update(props: UpdateAddressAggregateProps, now = new Date()): void {
    this.assertActive();
    AddressAggregate.assertValidDate(now, 'updatedAt');
    const nextLocation = props.location ?? this.location;
    const nextPostalCode = Object.prototype.hasOwnProperty.call(props, 'postalCode')
      ? props.postalCode ?? undefined
      : this.postalCode;
    if (props.location !== undefined && !(props.location instanceof AddressLocation)) {
      throw new InvalidAddressValueException('location', 'must be an AddressLocation value object');
    }
    if (props.details !== undefined && !(props.details instanceof AddressDetails)) {
      throw new InvalidAddressValueException('details', 'must be an AddressDetails value object');
    }
    if (props.buyer !== undefined && !(props.buyer instanceof BuyerIdentity)) {
      throw new InvalidAddressValueException('buyer', 'must be a BuyerIdentity value object');
    }
    if (props.recipient !== undefined && !(props.recipient instanceof RecipientIdentity)) {
      throw new InvalidAddressValueException('recipient', 'must be a RecipientIdentity value object');
    }
    if (nextPostalCode !== undefined && !(nextPostalCode instanceof CountryPostalCode)) {
      throw new InvalidAddressValueException('postalCode', 'must be a CountryPostalCode value object');
    }
    AddressAggregate.assertPostalCountry(nextLocation, nextPostalCode);

    const nextLabel = props.label === undefined ? this.label : AddressAggregate.normalizeLabel(props.label);
    const changed: string[] = [];
    if (nextLabel !== this.label) changed.push('label');
    if (nextLocation !== this.location) changed.push('location');
    if (props.details !== undefined && props.details !== this.details) changed.push('details');
    if (nextPostalCode !== this.postalCode) changed.push('postalCode');
    if (props.buyer !== undefined && props.buyer !== this.buyer) changed.push('buyer');
    if (props.recipient !== undefined && props.recipient !== this.recipient) changed.push('recipient');
    if (changed.length === 0) return;

    this.label = nextLabel;
    this.location = nextLocation;
    if (props.details !== undefined) this.details = props.details;
    this.postalCode = nextPostalCode;
    if (props.buyer !== undefined) this.buyer = props.buyer;
    if (props.recipient !== undefined) this.recipient = props.recipient;
    this.touch(now);
    this.raise('Address.Updated', now, { changedFields: changed });
  }

  markAsDefault(now = new Date()): void {
    this.assertActive();
    AddressAggregate.assertValidDate(now, 'updatedAt');
    if (this.isDefault) return;
    this.isDefault = true;
    this.touch(now);
    this.raise('Address.DefaultChanged', now, { isDefault: true });
  }

  unmarkAsDefault(now = new Date()): void {
    this.assertActive();
    AddressAggregate.assertValidDate(now, 'updatedAt');
    if (!this.isDefault) return;
    this.isDefault = false;
    this.touch(now);
    this.raise('Address.DefaultChanged', now, { isDefault: false });
  }

  delete(now = new Date()): void {
    this.assertActive();
    AddressAggregate.assertValidDate(now, 'deletedAt');
    this.deletedAt = new Date(now);
    this.touch(now);
    this.raise('Address.Deleted', now);
  }

  private raise(eventName: AddressDomainEvent['eventName'], now: Date, extra: Record<string, string | boolean | string[]> = {}): void {
    this.version += 1;
    this.addEvent(createAddressDomainEvent({
      eventName,
      aggregateId: this.id.toString(),
      aggregateVersion: this.version,
      occurredAt: now,
      payload: extra,
    }));
  }

  private touch(now: Date): void {
    this.updatedAt = new Date(now);
  }

  private assertActive(): void {
    if (this.deletedAt) throw new InvalidAddressValueException('address', 'is deleted');
  }

  private static assertValidDate(value: Date, field: string): void {
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new InvalidAddressValueException(field, 'must be a valid date');
    }
  }

  private static assertValueObjects(value: {
    location: AddressLocation;
    details: AddressDetails;
    buyer: BuyerIdentity;
    recipient: RecipientIdentity;
    postalCode?: CountryPostalCode;
  }): void {
    if (!(value.location instanceof AddressLocation) ||
        !(value.details instanceof AddressDetails) ||
        !(value.buyer instanceof BuyerIdentity) ||
        !(value.recipient instanceof RecipientIdentity) ||
        (value.postalCode !== undefined && !(value.postalCode instanceof CountryPostalCode))) {
      throw new InvalidAddressValueException('address', 'contains an invalid value object');
    }
  }

  private static assertPostalCountry(location: AddressLocation, postalCode?: CountryPostalCode): void {
    if (postalCode && postalCode.getCountryCode() !== location.getCountryCode()) {
      throw new InvalidAddressValueException('postalCode', 'country must match the address location');
    }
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

  getId(): string { return this.id.toString(); }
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
