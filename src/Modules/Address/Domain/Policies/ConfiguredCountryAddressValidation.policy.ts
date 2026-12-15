import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import { CountryCode } from '../ValueObjects/CountryCode.vo.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';

export type AddressAdministrativeArea = 'province' | 'city' | 'district' | 'region';
export type AddressDetailField = 'street' | 'alley' | 'plaque' | 'unit' | 'buildingName';

export interface CountryAddressPolicyConfiguration {
  readonly countryCode: string;
  readonly policyVersion: number;
  readonly postalCode: {
    readonly required: boolean;
    readonly format: 'ALPHANUMERIC' | 'DIGITS';
    readonly minLength: number;
    readonly maxLength: number;
  };
  readonly requiredAdministrativeAreas?: readonly AddressAdministrativeArea[];
  readonly requiredDetails?: readonly AddressDetailField[];
}

/** Data-driven policy suitable for owner configuration through the PCC boundary. */
export class ConfiguredCountryAddressValidationPolicy implements AddressValidationPolicy {
  readonly countryCode: string;
  readonly policyVersion: number;
  private readonly config: CountryAddressPolicyConfiguration;

  constructor(config: CountryAddressPolicyConfiguration) {
    if (!config || typeof config !== 'object') {
      throw new InvalidAddressValueException('countryPolicy', 'configuration is required');
    }
    if (typeof config.countryCode !== 'string') {
      throw new InvalidAddressValueException('countryCode', 'must be an ISO alpha-2 string');
    }
    const countryCode = CountryCode.create(config.countryCode).getValue();
    if (!Number.isSafeInteger(config.policyVersion) || config.policyVersion < 1) {
      throw new InvalidAddressValueException('policyVersion', 'must be a positive integer');
    }
    const postal = config.postalCode;
    if (!postal || typeof postal !== 'object' || Array.isArray(postal) || typeof postal.required !== 'boolean' ||
        !['ALPHANUMERIC', 'DIGITS'].includes(postal.format) ||
        !Number.isSafeInteger(postal.minLength) || !Number.isSafeInteger(postal.maxLength) ||
        postal.minLength < 1 || postal.maxLength > 32 || postal.minLength > postal.maxLength) {
      throw new InvalidAddressValueException('postalCodePolicy', 'contains invalid format or length bounds');
    }
    const allowedAreas: readonly string[] = ['province', 'city', 'district', 'region'];
    const allowedDetails: readonly string[] = ['street', 'alley', 'plaque', 'unit', 'buildingName'];
    if ((config.requiredAdministrativeAreas !== undefined && !Array.isArray(config.requiredAdministrativeAreas)) ||
        (config.requiredDetails !== undefined && !Array.isArray(config.requiredDetails))) {
      throw new InvalidAddressValueException('countryPolicy', 'required fields must be arrays');
    }
    const areas = [...(config.requiredAdministrativeAreas ?? [])];
    const details = [...(config.requiredDetails ?? [])];
    if (areas.some(value => !allowedAreas.includes(value)) ||
        new Set(areas).size !== areas.length ||
        details.some(value => !allowedDetails.includes(value)) ||
        new Set(details).size !== details.length) {
      throw new InvalidAddressValueException('countryPolicy', 'contains unsupported or duplicate required fields');
    }

    this.countryCode = countryCode;
    this.policyVersion = config.policyVersion;
    this.config = Object.freeze({
      countryCode,
      policyVersion: config.policyVersion,
      postalCode: Object.freeze({ ...postal }),
      requiredAdministrativeAreas: Object.freeze(areas),
      requiredDetails: Object.freeze(details),
    });
  }

  getConfiguration(): CountryAddressPolicyConfiguration {
    return {
      countryCode: this.config.countryCode,
      policyVersion: this.config.policyVersion,
      postalCode: { ...this.config.postalCode },
      requiredAdministrativeAreas: [...(this.config.requiredAdministrativeAreas ?? [])],
      requiredDetails: [...(this.config.requiredDetails ?? [])],
    };
  }

  normalizePhone(value: string): string {
    const normalized = value.trim().replace(/[\s()-]/gu, '');
    if (!/^\+[1-9][0-9]{7,14}$/.test(normalized)) {
      throw new InvalidAddressValueException('phone', 'must be a valid E.164 number for this country policy');
    }
    return normalized;
  }

  validate(input: Parameters<AddressValidationPolicy['validate']>[0]): void {
    if (input.location.getCountryCode() !== this.countryCode) {
      throw new InvalidAddressValueException('countryCode', 'does not match the configured country policy');
    }

    const areas: Record<AddressAdministrativeArea, string | undefined> = {
      province: input.location.getProvince().name,
      city: input.location.getCity().name,
      district: input.location.getDistrict()?.name,
      region: input.location.getRegion()?.name,
    };
    for (const field of this.config.requiredAdministrativeAreas ?? []) {
      if (!areas[field]?.trim()) {
        throw new InvalidAddressValueException(field, 'is required by the active country policy');
      }
    }

    const details: Record<AddressDetailField, string | undefined> = {
      street: input.details.getStreet(),
      alley: input.details.getAlley(),
      plaque: input.details.getPlaque(),
      unit: input.details.getUnit(),
      buildingName: input.details.getBuildingName(),
    };
    for (const field of this.config.requiredDetails ?? []) {
      if (!details[field]?.trim()) {
        throw new InvalidAddressValueException(field, 'is required by the active country policy');
      }
    }

    const postalCode = input.postalCode?.getValue();
    if (this.config.postalCode.required && postalCode === undefined) {
      throw new InvalidAddressValueException('postalCode', 'is required by the active country policy');
    }
    if (postalCode !== undefined) {
      const rule = this.config.postalCode;
      if (postalCode.length < rule.minLength || postalCode.length > rule.maxLength ||
          (rule.format === 'DIGITS' && !/^\d+$/.test(postalCode)) ||
          (rule.format === 'ALPHANUMERIC' && !/^[A-Z0-9][A-Z0-9 -]*$/i.test(postalCode))) {
        throw new InvalidAddressValueException('postalCode', 'does not match the active country policy');
      }
    }
  }
}
