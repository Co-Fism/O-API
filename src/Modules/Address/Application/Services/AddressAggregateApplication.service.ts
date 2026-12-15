import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AddressAggregate } from '../../Domain/Aggregates/Address.aggregate.js';
import { AddressAggregate as AddressAggregateRoot } from '../../Domain/Aggregates/Address.aggregate.js';
import { InvalidAddressValueException } from '../../Domain/Exceptions/InvalidAddressValue.exception.js';
import { AddressLocation } from '../../Domain/ValueObjects/AddressLocation.vo.js';
import { AddressDetails } from '../../Domain/ValueObjects/AddressDetails.vo.js';
import { BuyerIdentity } from '../../Domain/ValueObjects/BuyerIdentity.vo.js';
import { RecipientIdentity } from '../../Domain/ValueObjects/RecipientIdentity.vo.js';
import { CountryPostalCode } from '../../Domain/ValueObjects/CountryPostalCode.vo.js';
import { AddressCountryPolicyRegistry } from '../../Domain/Policies/AddressCountryPolicyRegistry.js';
import { UserId } from '../../../User/Domain/ValueObjects/UserId.vo.js';
import type { IUserRepository } from '../../../User/Domain/Repositories/User.repository.interface.js';
import type { AddressAggregateRepositoryPort } from '../Ports/AddressAggregateRepository.port.js';
import type { AddressUnitOfWorkPort } from '../Ports/AddressUnitOfWork.port.js';
import type { AddressEventAuditPort, AddressAuditContext } from '../Ports/AddressEventAudit.port.js';
import type { CreateAddressAggregateDto } from '../Dtos/CreateAddressAggregate.dto.js';
import type { UpdateAddressAggregateDto } from '../Dtos/UpdateAddressAggregate.dto.js';
import type { AddressAggregateResponseDto, AddressAggregatePageResponseDto } from '../Dtos/AddressAggregateResponse.dto.js';
import { AddressAggregateConcurrencyError, AddressDefaultConflictError } from '../Errors/AddressPersistence.errors.js';

type Cursor = { createdAt: string; aggregateId: string };

@Injectable()
export class AddressAggregateApplicationService {
  constructor(
    @Inject('AddressAggregateRepositoryPort')
    private readonly repository: AddressAggregateRepositoryPort,
    @Inject('AddressUnitOfWorkPort')
    private readonly unitOfWork: AddressUnitOfWorkPort,
    @Inject('IUserRepository')
    private readonly users: IUserRepository,
    @Inject('AddressEventAuditPort')
    private readonly eventAudit: AddressEventAuditPort,
    @Optional()
    @Inject(AddressCountryPolicyRegistry)
    private readonly countryPolicies: AddressCountryPolicyRegistry = new AddressCountryPolicyRegistry(),
  ) {}

  async create(
    ownerUserId: string,
    dto: CreateAddressAggregateDto,
    context: AddressAuditContext,
  ): Promise<AddressAggregateResponseDto> {
    const changed: AddressAggregate[] = [];
    try {
      const location = this.buildLocation(dto.location);
      const buyer = await this.resolveBuyer(ownerUserId, location.getCountryCode());
      const recipient = this.buildRecipient(dto.recipient, buyer, location.getCountryCode());
      const details = this.buildDetails(dto.details, location.getCountryCode());
      const postalCode = dto.postalCode === undefined
        ? undefined
        : CountryPostalCode.create(
            location.getCountryCode(),
            this.countryPolicies.resolve(location.getCountryCode()).normalizePostalCode?.(dto.postalCode) ?? dto.postalCode,
          );
      this.validateCountryPolicy(location, details, postalCode, buyer, recipient);
      const aggregate = AddressAggregateRoot.create({
        ownerUserId,
        label: dto.label,
        location,
        details,
        ...(postalCode ? { postalCode } : {}),
        buyer,
        recipient,
        isDefault: dto.isDefault ?? false,
      });

      const result = await this.unitOfWork.execute(async session => {
        changed.length = 0;
        if (aggregate.getIsDefault()) {
          const previous = await this.repository.findDefaultByOwner(ownerUserId, session);
          if (previous) {
            previous.unmarkAsDefault();
            await this.repository.save(previous, session);
            changed.push(previous);
          }
        }
        await this.repository.save(aggregate, session);
        changed.push(aggregate);
        await this.appendEvents(changed, context, session);
        return this.toResponse(aggregate);
      });
      this.clearCommittedEvents(changed);
      return result;
    } catch (error) {
      this.translateError(error);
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
    const records = await this.unitOfWork.execute(session =>
      this.repository.findActiveByOwner(ownerUserId, session, {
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
    const aggregate = await this.unitOfWork.execute(session =>
      this.repository.findDefaultByOwner(ownerUserId, session),
    );
    if (!aggregate || aggregate.isDeleted()) throw new NotFoundException('Default address not found.');
    return this.toResponse(aggregate);
  }

  async get(ownerUserId: string, addressId: string): Promise<AddressAggregateResponseDto> {
    const aggregate = await this.unitOfWork.execute(session =>
      this.repository.findById(addressId, ownerUserId, session),
    );
    if (!aggregate || aggregate.isDeleted()) throw new NotFoundException('Address not found.');
    return this.toResponse(aggregate);
  }

  /** Resolves the latest canonical sender identity for a checkout snapshot without mutating the saved address. */
  async getForCheckout(ownerUserId: string, addressId: string): Promise<AddressAggregateResponseDto> {
    const aggregate = await this.unitOfWork.execute(session =>
      this.repository.findById(addressId, ownerUserId, session),
    );
    if (!aggregate || aggregate.isDeleted()) throw new NotFoundException('Address not found.');
    return this.toCurrentIdentityResponse(ownerUserId, aggregate);
  }

  async update(
    ownerUserId: string,
    addressId: string,
    dto: UpdateAddressAggregateDto,
    context: AddressAuditContext,
  ): Promise<AddressAggregateResponseDto> {
    const changed: AddressAggregate[] = [];
    try {
      const result = await this.unitOfWork.execute(async session => {
        changed.length = 0;
        const aggregate = await this.requireActive(ownerUserId, addressId, session);
        this.assertExpectedVersion(aggregate, dto.expectedVersion);

        const requestedCountryCode = dto.location
          ? this.buildLocation(dto.location).getCountryCode()
          : aggregate.getLocation().getCountryCode();
        const buyer = await this.resolveBuyer(ownerUserId, requestedCountryCode);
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

        const policyLocation = location ?? aggregate.getLocation();
        const policyDetails = details ?? aggregate.getDetails();
        let policyPostalCode: CountryPostalCode | undefined;
        if (postalCodeUpdate instanceof CountryPostalCode) {
          policyPostalCode = postalCodeUpdate;
        } else if (postalCodeUpdate === undefined && aggregate.getPostalCode() !== undefined &&
            policyLocation.getCountryCode() === aggregate.getLocation().getCountryCode()) {
          policyPostalCode = CountryPostalCode.create(policyLocation.getCountryCode(), aggregate.getPostalCode()!);
        }
        this.validateCountryPolicy(policyLocation, policyDetails, policyPostalCode, nextBuyer, nextRecipient);

        aggregate.update({
          ...(dto.label !== undefined ? { label: dto.label } : {}),
          ...(location ? { location } : {}),
          ...(details ? { details } : {}),
          ...(postalCodeUpdate !== undefined ? { postalCode: postalCodeUpdate } : {}),
          ...(nextBuyer !== currentBuyer ? { buyer: nextBuyer } : {}),
          ...(nextRecipient !== aggregate.getRecipient() ? { recipient: nextRecipient } : {}),
        });
        if (aggregate.getAddressEvents().length) {
          await this.repository.save(aggregate, session);
          changed.push(aggregate);
          await this.appendEvents(changed, context, session);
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
      const result = await this.unitOfWork.execute(async session => {
        changed.length = 0;
        const target = await this.requireActive(ownerUserId, addressId, session);
        this.assertExpectedVersion(target, expectedVersion);
        if (target.getIsDefault()) return this.toResponse(target);

        const previous = await this.repository.findDefaultByOwner(ownerUserId, session);
        if (previous && previous.getId() !== target.getId()) {
          previous.unmarkAsDefault();
          await this.repository.save(previous, session);
          changed.push(previous);
        }
        target.markAsDefault();
        await this.repository.save(target, session);
        changed.push(target);
        await this.appendEvents(changed, context, session);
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
      const result = await this.unitOfWork.execute(async session => {
        changed.length = 0;
        const aggregate = await this.requireActive(ownerUserId, addressId, session);
        this.assertExpectedVersion(aggregate, expectedVersion);
        let promoted: AddressAggregate | undefined;
        if (aggregate.getIsDefault()) {
          const alternatives = await this.repository.findActiveByOwner(ownerUserId, session, { limit: 101 });
          promoted = alternatives.find(item => item.getId() !== aggregate.getId());
        }
        aggregate.delete();
        await this.repository.save(aggregate, session);
        changed.push(aggregate);
        if (promoted) {
          promoted.markAsDefault();
          await this.repository.save(promoted, session);
          changed.push(promoted);
        }
        await this.appendEvents(changed, context, session);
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

  private validateCountryPolicy(
    location: AddressLocation,
    details: AddressDetails,
    postalCode: CountryPostalCode | undefined,
    buyer: BuyerIdentity,
    recipient: RecipientIdentity,
  ): void {
    const policy = this.countryPolicies.resolve(location.getCountryCode());
    policy.validate({
      location,
      details,
      ...(postalCode ? { postalCode } : {}),
      buyer,
      recipient,
    });
  }

  private async resolveBuyer(ownerUserId: string, countryCode: string): Promise<BuyerIdentity> {
    const user = await this.users.findById(UserId.createFromPlain(ownerUserId));
    if (!user) throw new NotFoundException('Account not found.');
    const accountPhone = user.getPhonenumber()?.getValue();
    if (!accountPhone) {
      throw new UnprocessableEntityException('A valid account phone is required to save a delivery address.');
    }
    const policy = this.countryPolicies.resolve(countryCode);
    const defaultPhonePolicy = this.countryPolicies.resolve(this.countryPolicies.getDefaultCountryCode());
    const accountPhoneInput = /^\+[1-9][0-9]{7,14}$/.test(accountPhone)
      ? accountPhone
      : defaultPhonePolicy.normalizePhone(accountPhone);
    const fullName = policy.normalizeText?.(user.getFullname().getValue()) ?? user.getFullname().getValue();
    return BuyerIdentity.create({
      fullName,
      phone: policy.normalizePhone(accountPhoneInput),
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
    const policy = this.countryPolicies.resolve(countryCode);
    const configuration = this.countryPolicies.getConfiguration(countryCode);
    const fullNameRequired = configuration?.fields?.recipientFullName?.required ?? true;
    const phoneRequired = configuration?.fields?.recipientPhone?.required ?? true;
    if (dto.fullName === undefined && fullNameRequired) {
      throw new BadRequestException('Recipient fullName is required by the active country policy.');
    }
    if (dto.phone === undefined && phoneRequired) {
      throw new BadRequestException('Recipient phone is required by the active country policy.');
    }
    if (dto.fullName === undefined && dto.phone === undefined) {
      return RecipientIdentity.sameAsBuyer(buyer);
    }
    return RecipientIdentity.create({
      fullName: dto.fullName
        ? policy.normalizeText?.(dto.fullName) ?? dto.fullName
        : buyer.getFullName(),
      phone: dto.phone ? policy.normalizePhone(dto.phone) : buyer.getPhone(),
    });
  }

  private buildLocation(dto: CreateAddressAggregateDto['location']): AddressLocation {
    const countryCode = dto.countryCode ?? this.countryPolicies.getDefaultCountryCode();
    const normalize = (value: string): string => this.countryPolicies.resolve(countryCode).normalizeText?.(value) ?? value;
    return AddressLocation.create({
      countryCode,
      province: { ...dto.province, name: normalize(dto.province.name) },
      city: { ...dto.city, name: normalize(dto.city.name) },
      ...(dto.district ? { district: { ...dto.district, name: normalize(dto.district.name) } } : {}),
      ...(dto.region ? { region: { ...dto.region, name: normalize(dto.region.name) } } : {}),
    });
  }

  private buildDetails(dto: CreateAddressAggregateDto['details'], countryCode: string): AddressDetails {
    const policy = this.countryPolicies.resolve(countryCode);
    const normalize = (value: string): string => policy.normalizeText?.(value) ?? value;
    return AddressDetails.create({
      addressLine: normalize(dto.addressLine),
      ...(dto.street !== undefined ? { street: normalize(dto.street) } : {}),
      ...(dto.alley !== undefined ? { alley: normalize(dto.alley) } : {}),
      ...(dto.plaque !== undefined ? { plaque: normalize(dto.plaque) } : {}),
      ...(dto.unit !== undefined ? { unit: normalize(dto.unit) } : {}),
      ...(dto.buildingName !== undefined ? { buildingName: normalize(dto.buildingName) } : {}),
      ...(dto.deliveryInstructions !== undefined ? { deliveryInstructions: normalize(dto.deliveryInstructions) } : {}),
    });
  }

  private async requireActive(ownerUserId: string, addressId: string, session: import('mongoose').ClientSession): Promise<AddressAggregate> {
    const aggregate = await this.repository.findById(addressId, ownerUserId, session);
    if (!aggregate || aggregate.isDeleted()) throw new NotFoundException('Address not found.');
    return aggregate;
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
    session: import('mongoose').ClientSession,
  ): Promise<void> {
    const events = aggregates.flatMap(aggregate => aggregate.getAddressEvents());
    if (events.length) await this.eventAudit.append(events, context, session);
  }

  private clearCommittedEvents(aggregates: readonly AddressAggregate[]): void {
    for (const aggregate of aggregates) aggregate.clearEvents();
  }

  private async toCurrentIdentityResponse(
    ownerUserId: string,
    aggregate: AddressAggregate,
  ): Promise<AddressAggregateResponseDto> {
    const location = aggregate.getLocation();
    const details = aggregate.getDetails();
    const buyer = await this.resolveBuyer(ownerUserId, location.getCountryCode());
    const recipient = aggregate.getRecipient().isBuyer()
      ? RecipientIdentity.sameAsBuyer(buyer)
      : aggregate.getRecipient();
    const postalValue = aggregate.getPostalCode();
    const postalCode = postalValue
      ? CountryPostalCode.create(location.getCountryCode(), postalValue)
      : undefined;
    this.validateCountryPolicy(location, details, postalCode, buyer, recipient);
    return this.toResponse(aggregate, { buyer, recipient });
  }

  private toResponse(
    aggregate: AddressAggregate,
    identity?: { buyer: BuyerIdentity; recipient: RecipientIdentity },
  ): AddressAggregateResponseDto {
    const location = aggregate.getLocation();
    const details = aggregate.getDetails();
    const buyer = identity?.buyer ?? aggregate.getBuyer();
    const recipient = identity?.recipient ?? aggregate.getRecipient();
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
        province: location.getProvince(),
        city: location.getCity(),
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
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.aggregateId)) {
        throw new Error('cursor-invalid');
      }
      return { createdAt, aggregateId: parsed.aggregateId };
    } catch {
      throw new BadRequestException('Invalid address pagination cursor.');
    }
  }

  private translateError(error: unknown): never {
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
