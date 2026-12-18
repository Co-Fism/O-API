import { AddressAggregate, type AddressAggregateSnapshot } from '../../Domain/Aggregates/Address.aggregate.js';
import { AddressLocation } from '../../Domain/ValueObjects/AddressLocation.vo.js';
import { AddressDetails } from '../../Domain/ValueObjects/AddressDetails.vo.js';
import { BuyerIdentity } from '../../Domain/ValueObjects/BuyerIdentity.vo.js';
import { RecipientIdentity } from '../../Domain/ValueObjects/RecipientIdentity.vo.js';
import { CountryPostalCode } from '../../Domain/ValueObjects/CountryPostalCode.vo.js';
import { Types } from 'mongoose';
import type { AddressAggregatePersistenceSchema } from '../Schemas/AddressAggregatePersistence.schema.js';

type StoredArea = { id?: string; name: string };
type StoredLocation = {
  countryCode: string;
  province?: StoredArea;
  city?: StoredArea;
  district?: StoredArea;
  region?: StoredArea;
};
type StoredDetails = {
  addressLine: string;
  street?: string;
  alley?: string;
  plaque?: string;
  unit?: string;
  buildingName?: string;
  deliveryInstructions?: string;
};
type StoredIdentity = { fullName: string; phone: string };
type StoredRecipient = StoredIdentity & { isBuyer: boolean };

export interface AddressCreationRequestMetadata {
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
}

export class AddressAggregatePersistenceMapper {
  static toPersistence(
    aggregate: AddressAggregate,
    creationRequest?: AddressCreationRequestMetadata,
  ): Partial<AddressAggregatePersistenceSchema> {
    const location = aggregate.getLocation();
    const details = aggregate.getDetails();
    const buyer = aggregate.getBuyer();
    const recipient = aggregate.getRecipient();
    const postalCode = aggregate.getPostalCode();
    const deletedAt = aggregate.getDeletedAt();

    return {
      aggregateId: new Types.ObjectId(aggregate.getId()),
      ownerUserId: aggregate.getOwnerUserId(),
      ...(creationRequest ? {
        creationRequestId: creationRequest.idempotencyKey,
        creationRequestFingerprint: creationRequest.requestFingerprint,
      } : {}),
      label: aggregate.getLabel(),
      location: {
        countryCode: location.getCountryCode(),
        ...(location.getProvince() ? { province: location.getProvince() } : {}),
        ...(location.getCity() ? { city: location.getCity() } : {}),
        ...(location.getDistrict() ? { district: location.getDistrict() } : {}),
        ...(location.getRegion() ? { region: location.getRegion() } : {}),
      },
      details: {
        addressLine: details.getAddressLine(),
        ...(details.getStreet() ? { street: details.getStreet() } : {}),
        ...(details.getAlley() ? { alley: details.getAlley() } : {}),
        ...(details.getPlaque() ? { plaque: details.getPlaque() } : {}),
        ...(details.getUnit() ? { unit: details.getUnit() } : {}),
        ...(details.getBuildingName() ? { buildingName: details.getBuildingName() } : {}),
        ...(details.getDeliveryInstructions() ? { deliveryInstructions: details.getDeliveryInstructions() } : {}),
      },
      postalCode: postalCode ?? null,
      buyer: { fullName: buyer.getFullName(), phone: buyer.getPhone() },
      recipient: {
        fullName: recipient.getFullName(),
        phone: recipient.getPhone(),
        isBuyer: recipient.isBuyer(),
      },
      isDefault: aggregate.getIsDefault(),
      version: aggregate.getVersion(),
      createdAt: aggregate.getCreatedAt(),
      updatedAt: aggregate.getUpdatedAt(),
      deletedAt: deletedAt ?? null,
    };
  }

  static toDomain(record: AddressAggregatePersistenceSchema): AddressAggregate {
    const locationRecord = record.location as unknown as StoredLocation;
    const detailsRecord = record.details as unknown as StoredDetails;
    const buyerRecord = record.buyer as unknown as StoredIdentity;
    const recipientRecord = record.recipient as unknown as StoredRecipient;

    const location = AddressLocation.create({
      countryCode: locationRecord.countryCode,
      ...(locationRecord.province ? { province: locationRecord.province } : {}),
      ...(locationRecord.city ? { city: locationRecord.city } : {}),
      ...(locationRecord.district ? { district: locationRecord.district } : {}),
      ...(locationRecord.region ? { region: locationRecord.region } : {}),
    });
    const buyer = BuyerIdentity.create(buyerRecord);
    if (typeof recipientRecord.isBuyer !== 'boolean') {
      throw new TypeError('ADDRESS_PERSISTED_RECIPIENT_FLAG_INVALID');
    }
    if (recipientRecord.isBuyer &&
        (recipientRecord.fullName !== buyerRecord.fullName || recipientRecord.phone !== buyerRecord.phone)) {
      throw new Error('ADDRESS_PERSISTED_BUYER_RECIPIENT_SNAPSHOT_MISMATCH');
    }
    const recipient = recipientRecord.isBuyer
      ? RecipientIdentity.sameAsBuyer(buyer)
      : RecipientIdentity.create(recipientRecord);

    const snapshot: AddressAggregateSnapshot = {
      id: record.aggregateId.toHexString(),
      ownerUserId: record.ownerUserId,
      label: record.label,
      location,
      details: AddressDetails.create(detailsRecord),
      ...(record.postalCode !== undefined && record.postalCode !== null ? {
        postalCode: CountryPostalCode.create(location.getCountryCode(), record.postalCode),
      } : {}),
      buyer,
      recipient,
      isDefault: record.isDefault,
      version: record.version,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
      ...(record.deletedAt ? { deletedAt: new Date(record.deletedAt) } : {}),
    };

    return AddressAggregate.restore(snapshot);
  }
}
