import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AddressAggregate } from '../../Domain/Aggregates/Address.aggregate.js';
import { AddressAggregate as AddressAggregateRoot } from '../../Domain/Aggregates/Address.aggregate.js';
import { InvalidAddressValueException } from '../../Domain/Exceptions/InvalidAddressValue.exception.js';
import { AddressLocation } from '../../Domain/ValueObjects/AddressLocation.vo.js';
import { AddressDetails } from '../../Domain/ValueObjects/AddressDetails.vo.js';
import { BuyerIdentity } from '../../Domain/ValueObjects/BuyerIdentity.vo.js';
import { RecipientIdentity } from '../../Domain/ValueObjects/RecipientIdentity.vo.js';
import { CountryPostalCode } from '../../Domain/ValueObjects/CountryPostalCode.vo.js';
import { AddressId } from '../../Domain/ValueObjects/AddressId.vo.js';
import { AddressCountryPolicyRegistry } from '../../Domain/Policies/AddressCountryPolicyRegistry.js';
import { UserService } from '../../../User/Application/Services/User.service.js';
import type { AddressAggregateRepositoryPort } from '../Ports/AddressAggregateRepository.port.js';
import type { AddressTransactionContext, AddressUnitOfWorkPort } from '../Ports/AddressUnitOfWork.port.js';
import type { AddressEventAuditPort, AddressAuditContext } from '../Ports/AddressEventAudit.port.js';
import type { CreateAddressAggregateDto } from '../Dtos/CreateAddressAggregate.dto.js';
import type { UpdateAddressAggregateDto } from '../Dtos/UpdateAddressAggregate.dto.js';
import type { AddressAggregateResponseDto, AddressAggregatePageResponseDto } from '../Dtos/AddressAggregateResponse.dto.js';
import {
  AddressAggregateConcurrencyError,
  AddressDefaultConflictError,
  AddressCreationRequestConflictError,
  AddressPersistenceUnavailableError,
} from '../Errors/AddressPersistence.errors.js';

type Cursor = { createdAt: string; aggregateId: string };

@Injectable()
export class AddressAggregateApplicationService {
  constructor(
    @Inject('AddressAggregateRepositoryPort')
    private readonly repository: AddressAggregateRepositoryPort,
    @Inject('AddressUnitOfWorkPort')
    private readonly unitOfWork: AddressUnitOfWorkPort,
    @Inject(UserService)
    private readonly users: UserService,
    @Inject('AddressEventAuditPort')
    private readonly eventAudit: AddressEventAuditPort,
    @Inject(AddressCountryPolicyRegistry)
    private readonly countryPolicies: AddressCountryPolicyRegistry,
    @Inject('AddressSenderProfileCompletionEnabled')
    private readonly senderProfileCompletionEnabled = true,
  ) {}

  async create(
    ownerUserId: string,
    dto: CreateAddressAggregateDto,
    context: AddressAuditContext,
  ): Promise<AddressAggregateResponseDto> {
    const changed: AddressAggregate[] = [];
    let refreshedAccessToken: string | undefined;
    const idempotencyKey = context.idempotencyKey;
    try {
      if (typeof idempotencyKey !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
        throw new BadRequestException({
          code: 'ADDRESS_IDEMPOTENCY_KEY_REQUIRED',
          message: 'A valid UUID Idempotency-Key header is required for address creation.',
        });
      }
      const requestFingerprint = this.fingerprintCreateRequest(dto);
      const priorReceipt = await this.executeTransaction(transaction =>
        this.repository.findByCreationRequestId(ownerUserId, idempotencyKey, transaction),
      );
      if (priorReceipt) {
        if (priorReceipt.requestFingerprint !== requestFingerprint) {
          throw new ConflictException({
            code: 'ADDRESS_IDEMPOTENCY_KEY_REUSED',
            message: 'This Idempotency-Key was already used with a different address request.',
          });
        }
        return this.toResponse(priorReceipt.aggregate);
      }

      const location = this.buildLocation(dto.location);
      const senderPolicy = this.countryPolicies.resolve(location.getCountryCode());
      senderPolicy.validateLocation?.(location);

      // Complete every request-controlled validation before mutating the User profile.
      const label = senderPolicy.normalizeField?.('label', dto.label) ?? senderPolicy.normalizeText?.(dto.label) ?? dto.label;
      senderPolicy.validateField?.('label', label);
      const details = this.buildDetails(dto.details, location.getCountryCode());
      senderPolicy.validateField?.('addressLine', details.getAddressLine());
      senderPolicy.validateField?.('street', details.getStreet());
      senderPolicy.validateField?.('alley', details.getAlley());
      senderPolicy.validateField?.('plaque', details.getPlaque());
      senderPolicy.validateField?.('unit', details.getUnit());
      senderPolicy.validateField?.('buildingName', details.getBuildingName());
      senderPolicy.validateField?.('deliveryInstructions', details.getDeliveryInstructions());
      const postalCode = dto.postalCode === undefined
        ? undefined
        : CountryPostalCode.create(
            location.getCountryCode(),
            senderPolicy.normalizePostalCode?.(dto.postalCode) ?? dto.postalCode,
          );
      senderPolicy.validateField?.('postalCode', postalCode?.getValue());
      const recipientRules = this.countryPolicies.getConfiguration(location.getCountryCode())?.fields;
      if (dto.recipient.sameAsBuyer) {
        if (dto.recipient.fullName !== undefined || dto.recipient.phone !== undefined) {
          throw new BadRequestException('Recipient identity fields must be omitted when sameAsBuyer is true.');
        }
      } else {
        const recipientNameRequired = recipientRules?.recipientFullName?.required ?? true;
        const recipientPhoneRequired = recipientRules?.recipientPhone?.required ?? true;
        if (dto.recipient.fullName === undefined && recipientNameRequired) {
          throw new BadRequestException('Recipient fullName is required by the active country policy.');
        }
        if (dto.recipient.phone === undefined && recipientPhoneRequired) {
          throw new BadRequestException('Recipient phone is required by the active country policy.');
        }
        if (dto.recipient.fullName !== undefined) {
          const normalizedName = senderPolicy.normalizeField?.('recipientFullName', dto.recipient.fullName) ??
            senderPolicy.normalizeText?.(dto.recipient.fullName) ?? dto.recipient.fullName;
          senderPolicy.validateField?.('recipientFullName', normalizedName);
        }
        if (dto.recipient.phone !== undefined) {
          const normalizedPhone = senderPolicy.normalizePhone(dto.recipient.phone);
          senderPolicy.validateField?.('recipientPhone', normalizedPhone);
        }
      }

      const requestedSenderName = dto.senderFullName === undefined
        ? undefined
        : senderPolicy.normalizeField?.('senderFullName', dto.senderFullName) ?? senderPolicy.normalizeText?.(dto.senderFullName) ?? dto.senderFullName;
      if (requestedSenderName !== undefined) senderPolicy.validateField?.('senderFullName', requestedSenderName);
      const senderProfile = await this.users.ensureAddressSenderProfile(
        ownerUserId,
        requestedSenderName,
        this.senderProfileCompletionEnabled,
      );
      refreshedAccessToken = senderProfile.accessToken;
      const buyer = BuyerIdentity.create({
        fullName: senderPolicy.normalizeField?.('senderFullName', senderProfile.fullName) ?? senderPolicy.normalizeText?.(senderProfile.fullName) ?? senderProfile.fullName,
        phone: senderProfile.phone,
      });
      const recipient = this.buildRecipient(dto.recipient, buyer, location.getCountryCode());
      const aggregate = AddressAggregateRoot.create({
        ownerUserId,
        label,
        location,
        details,
        ...(postalCode ? { postalCode } : {}),
        buyer,
        recipient,
        isDefault: dto.isDefault ?? false,
      });
      this.validateCountryPolicy(location, details, postalCode, buyer, recipient, label);

      const result = await this.executeTransaction(async transaction => {
        changed.length = 0;
        if (aggregate.getIsDefault()) {
          const previous = await this.repository.findDefaultByOwner(ownerUserId, transaction);
          if (previous) {
            previous.unmarkAsDefault();
            await this.repository.save(previous, transaction);
            changed.push(previous);
          }
        }
        await this.repository.save(aggregate, transaction, {
          idempotencyKey,
          requestFingerprint,
        });
        changed.push(aggregate);
        await this.appendEvents(changed, context, transaction);
        return this.toResponse(aggregate);
      });
      this.clearCommittedEvents(changed);
      return refreshedAccessToken ? { ...result, accessToken: refreshedAccessToken } : result;
    } catch (error) {
      if (error instanceof AddressCreationRequestConflictError) {
        let committedReceipt;
        try {
          committedReceipt = await this.executeTransaction(transaction =>
            this.repository.findByCreationRequestId(ownerUserId, idempotencyKey!, transaction),
          );
        } catch {
          throw new ServiceUnavailableException({
            code: 'ADDRESS_CREATE_OUTCOME_INDETERMINATE',
            retryCode: 'ADDRESS_CREATE_RETRY_SAME_KEY',
            message: 'The create result could not be reconciled. Retry with the same Idempotency-Key.',
            ...(refreshedAccessToken ? { profileCompleted: true, accessToken: refreshedAccessToken } : {}),
          });
        }
        if (!committedReceipt) {
          throw new ServiceUnavailableException({
            code: 'ADDRESS_CREATE_OUTCOME_INDETERMINATE',
            retryCode: 'ADDRESS_CREATE_RETRY_SAME_KEY',
            message: 'The create result could not be reconciled. Retry with the same Idempotency-Key.',
            ...(refreshedAccessToken ? { profileCompleted: true, accessToken: refreshedAccessToken } : {}),
          });
        }
        if (committedReceipt.requestFingerprint !== this.fingerprintCreateRequest(dto)) {
          throw new ConflictException({
            code: 'ADDRESS_IDEMPOTENCY_KEY_REUSED',
            message: 'This Idempotency-Key was already used with a different address request.',
          });
        }
        return this.toResponse(committedReceipt.aggregate);
      }
      let translated: unknown = error;
      try {
        this.translateError(error);
      } catch (mappedError) {
        translated = mappedError;
      }
      if (refreshedAccessToken) {
        if (translated instanceof HttpException) {
          const response = translated.getResponse();
          const payload = typeof response === 'string'
            ? { message: response }
            : response && typeof response === 'object'
              ? response as Record<string, unknown>
              : { message: 'Address creation failed after account profile completion.' };
          const existingCode = typeof payload.code === 'string' ? payload.code : undefined;
          throw new HttpException({
            ...payload,
            ...(existingCode ? {} : { code: 'ADDRESS_PROFILE_COMPLETED_RETRY_REQUIRED' }),
            retryCode: 'ADDRESS_PROFILE_COMPLETED_RETRY_REQUIRED',
            profileCompleted: true,
            accessToken: refreshedAccessToken,
          }, translated.getStatus());
        }
        throw new ServiceUnavailableException({
          code: 'ADDRESS_PROFILE_COMPLETED_RETRY_REQUIRED',
          retryCode: 'ADDRESS_PROFILE_COMPLETED_RETRY_REQUIRED',
          message: 'The User profile was completed and previous sessions were revoked. Retry address creation with this access token.',
          profileCompleted: true,
          accessToken: refreshedAccessToken,
        });
      }
      throw translated;
    }
  }

  async list(
    ownerUserId: string,
    options: { limit?: number; cursor?: string } = {},
  ): Promise<AddressAggregatePageResponseDto> {
    const limit = options.limit ?? 25;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new BadRequestException('limit must be an integer between 1 and 100.');
    }
    const before = options.cursor ? this.decodeCursor(options.cursor) : undefined;
    const records = await this.executeTransaction(transaction =>
      this.repository.findActiveByOwner(ownerUserId, transaction, {
        limit: limit + 1,
        ...(before ? { before } : {}),
      }),
    );
    const hasMore = records.length > limit;
    const items = records.slice(0, limit);
    const last = items.at(-1);
    return {
      items: items.map(item => this.toResponse(item)),
      nextCursor: hasMore && last
        ? this.encodeCursor({ createdAt: last.getCreatedAt().toISOString(), aggregateId: last.getId() })
        : null,
    };
  }

  async getDefault(ownerUserId: string): Promise<AddressAggregateResponseDto> {
    const aggregate = await this.executeTransaction(transaction =>
      this.repository.findDefaultByOwner(ownerUserId, transaction),
    );
    if (!aggregate || aggregate.isDeleted()) throw new NotFoundException('Default address not found.');
    return this.toResponse(aggregate);
  }

  async get(ownerUserId: string, addressId: string): Promise<AddressAggregateResponseDto> {
    const canonicalAddressId = this.parseAddressId(addressId);
    const aggregate = await this.executeTransaction(transaction =>
      this.repository.findById(canonicalAddressId, ownerUserId, transaction),
    );
    if (!aggregate || aggregate.isDeleted()) throw new NotFoundException('Address not found.');
    return this.toResponse(aggregate);
  }

  async update(
    ownerUserId: string,
    addressId: string,
    dto: UpdateAddressAggregateDto,
    context: AddressAuditContext,
  ): Promise<AddressAggregateResponseDto> {
    const changed: AddressAggregate[] = [];
    try {
      const result = await this.executeTransaction(async transaction => {
        changed.length = 0;
        const aggregate = await this.requireActive(ownerUserId, addressId, transaction);
        this.assertExpectedVersion(aggregate, dto.expectedVersion);

        const requestedCountryCode = dto.location
          ? this.buildLocation(dto.location).getCountryCode()
          : aggregate.getLocation().getCountryCode();
        const senderPolicy = this.countryPolicies.resolve(requestedCountryCode);
        const requestedSenderName = dto.senderFullName === undefined
          ? aggregate.getBuyer().getFullName()
          : senderPolicy.normalizeField?.('senderFullName', dto.senderFullName) ??
            senderPolicy.normalizeText?.(dto.senderFullName) ?? dto.senderFullName;
        if (dto.senderFullName !== undefined) senderPolicy.validateField?.('senderFullName', requestedSenderName);
        // Updates may change this address's sender snapshot, but must never complete
        // or mutate the canonical User profile as a side effect.
        const buyer = await this.resolveBuyer(ownerUserId, requestedCountryCode, requestedSenderName);
        const currentBuyer = aggregate.getBuyer();
        const nextBuyer = currentBuyer.getFullName() === buyer.getFullName() &&
          currentBuyer.getPhone() === buyer.getPhone() ? currentBuyer : buyer;
        let nextRecipient = aggregate.getRecipient();
        if (dto.recipient?.sameAsBuyer) {
          if (dto.recipient.fullName !== undefined || dto.recipient.phone !== undefined) {
            throw new BadRequestException('Recipient identity fields must be omitted when sameAsBuyer is true.');
          }
          nextRecipient = aggregate.getRecipient().isBuyer() && nextBuyer === currentBuyer
            ? aggregate.getRecipient()
            : RecipientIdentity.sameAsBuyer(nextBuyer);
        } else if (dto.recipient) {
          const candidate = this.buildRecipient(dto.recipient, nextBuyer, requestedCountryCode);
          nextRecipient = !aggregate.getRecipient().isBuyer() &&
            candidate.getFullName() === aggregate.getRecipient().getFullName() &&
            candidate.getPhone() === aggregate.getRecipient().getPhone()
              ? aggregate.getRecipient()
              : candidate;
        } else if (nextRecipient.isBuyer()) {
          nextRecipient = nextBuyer === currentBuyer
            ? nextRecipient
            : RecipientIdentity.sameAsBuyer(nextBuyer);
        }

        const locationCandidate = dto.location ? this.buildLocation(dto.location) : undefined;
        const location = locationCandidate && !this.sameLocation(locationCandidate, aggregate.getLocation())
          ? locationCandidate
          : undefined;
        const detailsCandidate = dto.details ? this.buildDetails(dto.details, requestedCountryCode) : undefined;
        const details = detailsCandidate && !this.sameDetails(detailsCandidate, aggregate.getDetails())
          ? detailsCandidate
          : undefined;
        let postalCodeUpdate: CountryPostalCode | null | undefined;
        if (dto.postalCode !== undefined) {
          if (dto.postalCode === null) {
            if (aggregate.getPostalCode() !== undefined) postalCodeUpdate = null;
          } else {
            const candidate = CountryPostalCode.create(
              location?.getCountryCode() ?? aggregate.getLocation().getCountryCode(),
              this.countryPolicies.resolve(location?.getCountryCode() ?? aggregate.getLocation().getCountryCode()).normalizePostalCode?.(dto.postalCode!) ?? dto.postalCode!,
            );
            if (candidate.getValue() !== aggregate.getPostalCode() ||
                candidate.getCountryCode() !== aggregate.getLocation().getCountryCode()) {
              postalCodeUpdate = candidate;
            }
          }
        }

        // A postal code belongs to its country. Never carry the previous
        // country's value into a new country, even if it matches the destination
        // format; a required destination code must be supplied again.
        if (requestedCountryCode !== aggregate.getLocation().getCountryCode() &&
            dto.postalCode === undefined && aggregate.getPostalCode() !== undefined) {
          postalCodeUpdate = null;
        }

        const policyLocation = location ?? aggregate.getLocation();
        const policyDetails = details ?? aggregate.getDetails();
        let policyPostalCode: CountryPostalCode | undefined;
        if (postalCodeUpdate instanceof CountryPostalCode) {
          policyPostalCode = postalCodeUpdate;
        } else if (postalCodeUpdate === undefined && aggregate.getPostalCode() !== undefined &&
            policyLocation.getCountryCode() === aggregate.getLocation().getCountryCode()) {
          policyPostalCode = CountryPostalCode.create(policyLocation.getCountryCode(), aggregate.getPostalCode()!);
        }
        const updatePolicy = this.countryPolicies.resolve(policyLocation.getCountryCode());
        const normalizedLabel = dto.label === undefined
          ? aggregate.getLabel()
          : updatePolicy.normalizeField?.('label', dto.label) ?? updatePolicy.normalizeText?.(dto.label) ?? dto.label;
        if (dto.label !== undefined) updatePolicy.validateField?.('label', normalizedLabel);
        this.validateCountryPolicy(policyLocation, policyDetails, policyPostalCode, nextBuyer, nextRecipient, normalizedLabel);

        aggregate.update({
          ...(dto.label !== undefined ? { label: normalizedLabel } : {}),
          ...(location ? { location } : {}),
          ...(details ? { details } : {}),
          ...(postalCodeUpdate !== undefined ? { postalCode: postalCodeUpdate } : {}),
          ...(nextBuyer !== currentBuyer ? { buyer: nextBuyer } : {}),
          ...(nextRecipient !== aggregate.getRecipient() ? { recipient: nextRecipient } : {}),
        });
        if (aggregate.getAddressEvents().length) {
          await this.repository.save(aggregate, transaction);
          changed.push(aggregate);
          await this.appendEvents(changed, context, transaction);
        }
        return this.toResponse(aggregate);
      });
      this.clearCommittedEvents(changed);
      return result;
    } catch (error) {
      this.translateError(error);
    }
  }

  async setDefault(
    ownerUserId: string,
    addressId: string,
    expectedVersion: number,
    context: AddressAuditContext,
  ): Promise<AddressAggregateResponseDto> {
    const changed: AddressAggregate[] = [];
    try {
      const result = await this.executeTransaction(async transaction => {
        changed.length = 0;
        const target = await this.requireActive(ownerUserId, addressId, transaction);
        this.assertExpectedVersion(target, expectedVersion);
        if (target.getIsDefault()) return this.toResponse(target);

        const previous = await this.repository.findDefaultByOwner(ownerUserId, transaction);
        if (previous && previous.getId() !== target.getId()) {
          previous.unmarkAsDefault();
          await this.repository.save(previous, transaction);
          changed.push(previous);
        }
        target.markAsDefault();
        await this.repository.save(target, transaction);
        changed.push(target);
        await this.appendEvents(changed, context, transaction);
        return this.toResponse(target);
      });
      this.clearCommittedEvents(changed);
      return result;
    } catch (error) {
      this.translateError(error);
    }
  }

  async delete(
    ownerUserId: string,
    addressId: string,
    expectedVersion: number,
    context: AddressAuditContext,
  ): Promise<{ id: string; deleted: true; promotedDefaultId: string | null }> {
    const changed: AddressAggregate[] = [];
    try {
      const result = await this.executeTransaction(async transaction => {
        changed.length = 0;
        const aggregate = await this.requireActive(ownerUserId, addressId, transaction);
        this.assertExpectedVersion(aggregate, expectedVersion);
        let promoted: AddressAggregate | undefined;
        if (aggregate.getIsDefault()) {
          const alternatives = await this.repository.findActiveByOwner(ownerUserId, transaction, { limit: 101 });
          promoted = alternatives.find(item => item.getId() !== aggregate.getId());
        }
        aggregate.delete();
        await this.repository.save(aggregate, transaction);
        changed.push(aggregate);
        if (promoted) {
          promoted.markAsDefault();
          await this.repository.save(promoted, transaction);
          changed.push(promoted);
        }
        await this.appendEvents(changed, context, transaction);
        return {
          id: aggregate.getId(),
          deleted: true as const,
          promotedDefaultId: promoted?.getId() ?? null,
        };
      });
      this.clearCommittedEvents(changed);
      return result;
    } catch (error) {
      this.translateError(error);
    }
  }

  private async executeTransaction<T>(
    work: (context: AddressTransactionContext) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.unitOfWork.execute(work);
    } catch (error) {
      this.translateError(error);
    }
  }

  private fingerprintCreateRequest(dto: CreateAddressAggregateDto): string {
    const canonicalize = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(canonicalize);
      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        return Object.fromEntries(
          Object.keys(record)
            .filter(key => record[key] !== undefined)
            .sort()
            .map(key => [key, canonicalize(record[key])]),
        );
      }
      return value;
    };
    return createHash('sha256')
      .update(JSON.stringify(canonicalize(dto)))
      .digest('hex');
  }

  private validateCountryPolicy(
    location: AddressLocation,
    details: AddressDetails,
    postalCode: CountryPostalCode | undefined,
    buyer: BuyerIdentity,
    recipient: RecipientIdentity,
    label?: string,
  ): void {
    const policy = this.countryPolicies.resolve(location.getCountryCode());
    policy.validate({
      location,
      details,
      ...(postalCode ? { postalCode } : {}),
      buyer,
      recipient,
      ...(label !== undefined ? { label } : {}),
    });
  }

  private async resolveBuyer(
    ownerUserId: string,
    countryCode: string,
    senderFullName: string,
  ): Promise<BuyerIdentity> {
    const profile = await this.users.ensureAddressSenderProfile(ownerUserId, senderFullName, false);
    const policy = this.countryPolicies.resolve(countryCode);
    return BuyerIdentity.create({
      fullName: policy.normalizeField?.('senderFullName', profile.fullName) ?? policy.normalizeText?.(profile.fullName) ?? profile.fullName,
      phone: profile.phone,
    });
  }

  private buildRecipient(
    dto: CreateAddressAggregateDto['recipient'],
    buyer: BuyerIdentity,
    countryCode: string,
  ): RecipientIdentity {
    if (dto.sameAsBuyer) {
      if (dto.fullName !== undefined || dto.phone !== undefined) {
        throw new BadRequestException('Recipient identity fields must be omitted when sameAsBuyer is true.');
      }
      return RecipientIdentity.sameAsBuyer(buyer);
    }

    const fieldRules = this.countryPolicies.getConfiguration(countryCode)?.fields;
    const fullNameRequired = fieldRules?.recipientFullName?.required ?? true;
    const phoneRequired = fieldRules?.recipientPhone?.required ?? true;
    if (dto.fullName === undefined && fullNameRequired) {
      throw new BadRequestException('Recipient fullName is required by the active country policy.');
    }
    if (dto.phone === undefined && phoneRequired) {
      throw new BadRequestException('Recipient phone is required by the active country policy.');
    }
    if (dto.fullName === undefined && dto.phone === undefined) {
      return RecipientIdentity.sameAsBuyer(buyer);
    }

    const policy = this.countryPolicies.resolve(countryCode);
    return RecipientIdentity.create({
      fullName: dto.fullName === undefined
        ? buyer.getFullName()
        : policy.normalizeField?.('recipientFullName', dto.fullName) ?? policy.normalizeText?.(dto.fullName) ?? dto.fullName,
      phone: dto.phone === undefined ? buyer.getPhone() : policy.normalizePhone(dto.phone),
    });
  }

  private buildLocation(dto: CreateAddressAggregateDto['location']): AddressLocation {
    const countryCode = dto.countryCode ?? this.countryPolicies.getDefaultCountryCode();
    const policy = this.countryPolicies.resolve(countryCode);
    const normalize = (field: string, value: string): string => policy.normalizeField?.(field, value) ?? policy.normalizeText?.(value) ?? value;
    return AddressLocation.create({
      countryCode,
      ...(dto.province ? { province: { ...dto.province, name: normalize('province', dto.province.name) } } : {}),
      ...(dto.city ? { city: { ...dto.city, name: normalize('city', dto.city.name) } } : {}),
      ...(dto.district ? { district: { ...dto.district, name: normalize('district', dto.district.name) } } : {}),
      ...(dto.region ? { region: { ...dto.region, name: normalize('region', dto.region.name) } } : {}),
    });
  }

  private buildDetails(dto: CreateAddressAggregateDto['details'], countryCode: string): AddressDetails {
    const policy = this.countryPolicies.resolve(countryCode);
    const normalize = (field: string, value: string): string => policy.normalizeField?.(field, value) ?? policy.normalizeText?.(value) ?? value;
    return AddressDetails.create({
      addressLine: normalize('addressLine', dto.addressLine),
      ...(dto.street !== undefined ? { street: normalize('street', dto.street) } : {}),
      ...(dto.alley !== undefined ? { alley: normalize('alley', dto.alley) } : {}),
      ...(dto.plaque !== undefined ? { plaque: normalize('plaque', dto.plaque) } : {}),
      ...(dto.unit !== undefined ? { unit: normalize('unit', dto.unit) } : {}),
      ...(dto.buildingName !== undefined ? { buildingName: normalize('buildingName', dto.buildingName) } : {}),
      ...(dto.deliveryInstructions !== undefined ? { deliveryInstructions: normalize('deliveryInstructions', dto.deliveryInstructions) } : {}),
    });
  }

  private async requireActive(ownerUserId: string, addressId: string, context: AddressTransactionContext): Promise<AddressAggregate> {
    const canonicalAddressId = this.parseAddressId(addressId);
    const aggregate = await this.repository.findById(canonicalAddressId, ownerUserId, context);
    if (!aggregate || aggregate.isDeleted()) throw new NotFoundException('Address not found.');
    return aggregate;
  }

  private parseAddressId(value: string): string {
    try {
      return AddressId.createFromPlain(value).toString();
    } catch {
      throw new BadRequestException('Invalid Address ID. Expected 24 hexadecimal characters.');
    }
  }

  private assertExpectedVersion(aggregate: AddressAggregate, expectedVersion: number): void {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw new BadRequestException('expectedVersion must be a positive integer.');
    }
    if (aggregate.getVersion() !== expectedVersion) {
      throw new ConflictException({
        code: 'ADDRESS_VERSION_CONFLICT',
        message: 'Address has changed since it was read. Reload it before retrying.',
        currentVersion: aggregate.getVersion(),
      });
    }
  }

  private async appendEvents(
    aggregates: readonly AddressAggregate[],
    context: AddressAuditContext,
    transaction: AddressTransactionContext,
  ): Promise<void> {
    const events = aggregates.flatMap(aggregate => aggregate.getAddressEvents());
    if (events.length) await this.eventAudit.append(events, context, transaction);
  }

  private clearCommittedEvents(aggregates: readonly AddressAggregate[]): void {
    for (const aggregate of aggregates) aggregate.clearEvents();
  }

  private toResponse(aggregate: AddressAggregate): AddressAggregateResponseDto {
    const location = aggregate.getLocation();
    const details = aggregate.getDetails();
    const buyer = aggregate.getBuyer();
    const recipient = aggregate.getRecipient();
    const district = location.getDistrict();
    const region = location.getRegion();
    const street = details.getStreet();
    const alley = details.getAlley();
    const plaque = details.getPlaque();
    const unit = details.getUnit();
    const buildingName = details.getBuildingName();
    const deliveryInstructions = details.getDeliveryInstructions();
    return {
      id: aggregate.getId(),
      ownerUserId: aggregate.getOwnerUserId(),
      label: aggregate.getLabel(),
      location: {
        countryCode: location.getCountryCode(),
        ...(location.getProvince() ? { province: location.getProvince()! } : {}),
        ...(location.getCity() ? { city: location.getCity()! } : {}),
        ...(district !== undefined ? { district } : {}),
        ...(region !== undefined ? { region } : {}),
      },
      details: {
        addressLine: details.getAddressLine(),
        ...(street !== undefined ? { street } : {}),
        ...(alley !== undefined ? { alley } : {}),
        ...(plaque !== undefined ? { plaque } : {}),
        ...(unit !== undefined ? { unit } : {}),
        ...(buildingName !== undefined ? { buildingName } : {}),
        ...(deliveryInstructions !== undefined ? { deliveryInstructions } : {}),
      },
      postalCode: aggregate.getPostalCode() ?? null,
      senderFullName: buyer.getFullName(),
      buyer: { fullName: buyer.getFullName(), phone: buyer.getPhone() },
      recipient: {
        fullName: recipient.getFullName(),
        phone: recipient.getPhone(),
        sameAsBuyer: recipient.isBuyer(),
      },
      isDefault: aggregate.getIsDefault(),
      version: aggregate.getVersion(),
      createdAt: aggregate.getCreatedAt().toISOString(),
      updatedAt: aggregate.getUpdatedAt().toISOString(),
    };
  }

  private sameLocation(left: AddressLocation, right: AddressLocation): boolean {
    return left.getCountryCode() === right.getCountryCode() &&
      JSON.stringify(left.getProvince()) === JSON.stringify(right.getProvince()) &&
      JSON.stringify(left.getCity()) === JSON.stringify(right.getCity()) &&
      JSON.stringify(left.getDistrict() ?? null) === JSON.stringify(right.getDistrict() ?? null) &&
      JSON.stringify(left.getRegion() ?? null) === JSON.stringify(right.getRegion() ?? null);
  }

  private sameDetails(left: AddressDetails, right: AddressDetails): boolean {
    return left.getAddressLine() === right.getAddressLine() &&
      left.getStreet() === right.getStreet() &&
      left.getAlley() === right.getAlley() &&
      left.getPlaque() === right.getPlaque() &&
      left.getUnit() === right.getUnit() &&
      left.getBuildingName() === right.getBuildingName() &&
      left.getDeliveryInstructions() === right.getDeliveryInstructions();
  }

  private encodeCursor(cursor: Cursor): string {
    return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
  }

  private decodeCursor(value: string): { createdAt: Date; aggregateId: string } {
    try {
      if (value.length > 512) throw new Error('cursor-too-long');
      const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Cursor;
      const createdAt = new Date(parsed.createdAt);
      if (!Number.isFinite(createdAt.getTime()) ||
          typeof parsed.aggregateId !== 'string' ||
          !/^[0-9a-f]{24}$/i.test(parsed.aggregateId)) {
        throw new Error('cursor-invalid');
      }
      return { createdAt, aggregateId: parsed.aggregateId };
    } catch {
      throw new BadRequestException('Invalid address pagination cursor.');
    }
  }

  private translateError(error: unknown): never {
    if (error instanceof AddressPersistenceUnavailableError) {
      throw new ServiceUnavailableException({
        code: 'ADDRESS_PERSISTENCE_UNAVAILABLE',
        retryCode: 'ADDRESS_CREATE_RETRY_SAME_KEY',
        message: 'Address persistence is temporarily unavailable. Retry with the same Idempotency-Key.',
      });
    }
    if (error instanceof InvalidAddressValueException) throw new BadRequestException(error.message);
    if (error instanceof AddressAggregateConcurrencyError || error instanceof AddressDefaultConflictError) {
      throw new ConflictException({
        code: error instanceof AddressDefaultConflictError
          ? 'ADDRESS_DEFAULT_CONFLICT'
          : 'ADDRESS_CONCURRENCY_CONFLICT',
        message: 'Address changed concurrently. Reload the latest state and retry.',
      });
    }
    if (error instanceof Error && error.message === 'ADDRESS_EVENT_AUDIT_UNAVAILABLE') {
      throw new ServiceUnavailableException('Address audit infrastructure is unavailable; no change was committed.');
    }
    throw error;
  }
}
