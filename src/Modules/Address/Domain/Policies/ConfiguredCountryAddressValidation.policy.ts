import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import { CountryCode } from '../ValueObjects/CountryCode.vo.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';

export type AddressAdministrativeArea = 'province' | 'city' | 'district' | 'region';
export type AddressDetailField = 'street' | 'alley' | 'plaque' | 'unit' | 'buildingName';

export interface CountryGeographicCity {
  readonly id: string;
  readonly name: string;
}

export interface CountryGeographicProvince {
  readonly id: string;
  readonly name: string;
  readonly cities: readonly CountryGeographicCity[];
}

/**
 * Serializable country policy. This is deliberately data-only: no executable
 * expressions, callbacks, dynamic imports, or client-provided overrides.
 */
export interface CountryAddressPolicyConfiguration {
  readonly countryCode: string;
  readonly policyVersion: number;
  readonly enabled?: boolean;
  readonly postalCode: {
    readonly required: boolean;
    readonly format: 'ALPHANUMERIC' | 'DIGITS';
    readonly minLength: number;
    readonly maxLength: number;
    readonly normalizeDigits?: boolean;
    readonly uppercase?: boolean;
  };
  readonly phone?: {
    readonly mode: 'E164' | 'IR_MOBILE_OR_E164';
    readonly countryCallingCode?: string;
    readonly nationalPrefix?: string;
    readonly nationalLength?: number;
    readonly normalizeDigits?: boolean;
  };
  readonly presentation?: {
    readonly language: string;
    readonly locale: string;
    readonly direction: 'ltr' | 'rtl';
    readonly addressFormat: readonly string[];
    readonly labels?: Readonly<Record<string, string>>;
  };
  readonly normalization?: {
    readonly unicodeForm: 'NFC' | 'NFKC';
    readonly normalizePersianArabicDigits: boolean;
    readonly trimWhitespace: boolean;
    readonly collapseWhitespace: boolean;
  };
  readonly geography?: {
    readonly enforceCatalog: boolean;
    readonly provinceLabel?: string;
    readonly cityLabel?: string;
    readonly districtLabel?: string;
    readonly provinces: readonly CountryGeographicProvince[];
  };
  readonly requiredAdministrativeAreas?: readonly AddressAdministrativeArea[];
  readonly requiredDetails?: readonly AddressDetailField[];
}

function asciiDigits(value: string): string {
  return value
    .replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/gu, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
}

/** Data-driven policy implementation loaded from a versioned country JSON file. */
export class ConfiguredCountryAddressValidationPolicy implements AddressValidationPolicy {
  readonly countryCode: string;
  readonly policyVersion: number;
  private readonly config: CountryAddressPolicyConfiguration;

  constructor(config: CountryAddressPolicyConfiguration) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new InvalidAddressValueException('countryPolicy', 'configuration is required');
    }
    if (typeof config.countryCode !== 'string') {
      throw new InvalidAddressValueException('countryCode', 'must be an ISO alpha-2 string');
    }
    const countryCode = CountryCode.create(config.countryCode).getValue();
    if (!Number.isSafeInteger(config.policyVersion) || config.policyVersion < 1) {
      throw new InvalidAddressValueException('policyVersion', 'must be a positive integer');
    }
    if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
      throw new InvalidAddressValueException('enabled', 'must be boolean');
    }
    const postal = config.postalCode;
    if (!postal || typeof postal !== 'object' || Array.isArray(postal) ||
        typeof postal.required !== 'boolean' ||
        !['ALPHANUMERIC', 'DIGITS'].includes(postal.format) ||
        !Number.isSafeInteger(postal.minLength) || !Number.isSafeInteger(postal.maxLength) ||
        postal.minLength < 1 || postal.maxLength > 32 || postal.minLength > postal.maxLength) {
      throw new InvalidAddressValueException('postalCodePolicy', 'contains invalid format or length bounds');
    }

    const phone = config.phone ?? { mode: countryCode === 'IR' ? 'IR_MOBILE_OR_E164' as const : 'E164' as const };
    if (!['E164', 'IR_MOBILE_OR_E164'].includes(phone.mode)) {
      throw new InvalidAddressValueException('phonePolicy', 'contains an unsupported phone mode');
    }
    if (phone.mode === 'IR_MOBILE_OR_E164' &&
        (typeof phone.countryCallingCode !== 'string' || !/^\+[1-9][0-9]{0,2}$/.test(phone.countryCallingCode) ||
         typeof phone.nationalPrefix !== 'string' || !/^\d$/.test(phone.nationalPrefix) ||
         !Number.isSafeInteger(phone.nationalLength) || phone.nationalLength! < 8 || phone.nationalLength! > 15)) {
      throw new InvalidAddressValueException('phonePolicy', 'Iranian national phone configuration is incomplete');
    }

    const allowedAreas: readonly string[] = ['province', 'city', 'district', 'region'];
    const allowedDetails: readonly string[] = ['street', 'alley', 'plaque', 'unit', 'buildingName'];
    const areas = [...(config.requiredAdministrativeAreas ?? [])];
    const details = [...(config.requiredDetails ?? [])];
    if ((config.requiredAdministrativeAreas !== undefined && !Array.isArray(config.requiredAdministrativeAreas)) ||
        (config.requiredDetails !== undefined && !Array.isArray(config.requiredDetails)) ||
        areas.some(value => !allowedAreas.includes(value)) || new Set(areas).size !== areas.length ||
        details.some(value => !allowedDetails.includes(value)) || new Set(details).size !== details.length) {
      throw new InvalidAddressValueException('countryPolicy', 'contains unsupported or duplicate required fields');
    }

    if (config.presentation) {
      const p = config.presentation;
      if (!/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(p.language) ||
          !/^[a-z]{2,3}(?:-[A-Z0-9]{2,8})*$/.test(p.locale) ||
          !['ltr', 'rtl'].includes(p.direction) || !Array.isArray(p.addressFormat) ||
          p.addressFormat.length === 0 || p.addressFormat.some(item =>
            typeof item !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(item))) {
        throw new InvalidAddressValueException('presentation', 'contains invalid language, locale, direction, or address format');
      }
    }

    if (config.normalization && (
      !['NFC', 'NFKC'].includes(config.normalization.unicodeForm) ||
      typeof config.normalization.normalizePersianArabicDigits !== 'boolean' ||
      typeof config.normalization.trimWhitespace !== 'boolean' ||
      typeof config.normalization.collapseWhitespace !== 'boolean'
    )) {
      throw new InvalidAddressValueException('normalization', 'contains unsupported normalization settings');
    }

    if (config.geography) {
      if (typeof config.geography.enforceCatalog !== 'boolean' || !Array.isArray(config.geography.provinces)) {
        throw new InvalidAddressValueException('geography', 'must include enforceCatalog and a provinces array');
      }
      const provinceIds = new Set<string>();
      for (const province of config.geography.provinces) {
        if (!province || typeof province.id !== 'string' || !province.id.trim() ||
            typeof province.name !== 'string' || !province.name.trim() ||
            !Array.isArray(province.cities) || provinceIds.has(province.id)) {
          throw new InvalidAddressValueException('geography.provinces', 'contains an invalid or duplicate province');
        }
        provinceIds.add(province.id);
        const cityIds = new Set<string>();
        for (const city of province.cities) {
          if (!city || typeof city.id !== 'string' || !city.id.trim() ||
              typeof city.name !== 'string' || !city.name.trim() || cityIds.has(city.id)) {
            throw new InvalidAddressValueException('geography.cities', 'contains an invalid or duplicate city');
          }
          cityIds.add(city.id);
        }
      }
    }

    this.countryCode = countryCode;
    this.policyVersion = config.policyVersion;
    this.config = Object.freeze({
      ...config,
      countryCode,
      postalCode: Object.freeze({ ...postal }),
      phone: Object.freeze({ ...phone }),
      ...(config.presentation ? { presentation: Object.freeze({
        ...config.presentation,
        addressFormat: Object.freeze([...config.presentation.addressFormat]),
        ...(config.presentation.labels ? { labels: Object.freeze({ ...config.presentation.labels }) } : {}),
      }) } : {}),
      ...(config.normalization ? { normalization: Object.freeze({ ...config.normalization }) } : {}),
      ...(config.geography ? { geography: Object.freeze({
        ...config.geography,
        provinces: Object.freeze(config.geography.provinces.map(province => Object.freeze({
          ...province,
          cities: Object.freeze(province.cities.map(city => Object.freeze({ ...city }))),
        }))),
      }) } : {}),
      requiredAdministrativeAreas: Object.freeze(areas),
      requiredDetails: Object.freeze(details),
    });
  }

  getConfiguration(): CountryAddressPolicyConfiguration {
    return structuredClone(this.config);
  }

  normalizePhone(value: string): string {
    const phonePolicy = this.config.phone ?? { mode: this.countryCode === 'IR' ? 'IR_MOBILE_OR_E164' as const : 'E164' as const };
    const source = phonePolicy.normalizeDigits === false ? value : asciiDigits(value);
    const normalized = source.trim().replace(/[\s().-]/gu, '');
    if (phonePolicy.mode === 'IR_MOBILE_OR_E164' &&
        phonePolicy.nationalPrefix && phonePolicy.countryCallingCode && phonePolicy.nationalLength &&
        normalized.length === phonePolicy.nationalLength &&
        normalized.startsWith(phonePolicy.nationalPrefix) && /^\d+$/.test(normalized)) {
      return phonePolicy.countryCallingCode + normalized.slice(phonePolicy.nationalPrefix.length);
    }
    if (/^\+[1-9][0-9]{7,14}$/.test(normalized)) return normalized;
    throw new InvalidAddressValueException('phone', 'does not match the active country phone policy');
  }

  normalizeText(value: string): string {
    const normalization = this.config.normalization;
    let normalized = value.normalize(normalization?.unicodeForm ?? 'NFC');
    if (normalization?.trimWhitespace !== false) normalized = normalized.trim();
    if (normalization?.collapseWhitespace !== false) normalized = normalized.replace(/\s+/gu, ' ');
    return normalized;
  }

  normalizePostalCode(value: string): string {
    const normalization = this.config.normalization;
    let normalized = this.config.postalCode.normalizeDigits === false || normalization?.normalizePersianArabicDigits === false ? value : asciiDigits(value);
    normalized = normalized.normalize(normalization?.unicodeForm ?? 'NFC');
    if (normalization?.trimWhitespace !== false) normalized = normalized.trim();
    if (normalization?.collapseWhitespace !== false) normalized = normalized.replace(/\s+/gu, ' ');
    if (this.config.postalCode.uppercase !== false) normalized = normalized.toUpperCase();
    return normalized;
  }

  validate(input: Parameters<AddressValidationPolicy['validate']>[0]): void {
    if (input.location.getCountryCode() !== this.countryCode) {
      throw new InvalidAddressValueException('countryCode', 'does not match the configured country policy');
    }

    const areas: Record<AddressAdministrativeArea, { id?: string; name: string } | undefined> = {
      province: input.location.getProvince(),
      city: input.location.getCity(),
      district: input.location.getDistrict(),
      region: input.location.getRegion(),
    };
    for (const field of this.config.requiredAdministrativeAreas ?? []) {
      if (!areas[field]?.name.trim()) {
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

    const geography = this.config.geography;
    if (geography?.enforceCatalog) {
      const province = input.location.getProvince();
      const provinceEntry = geography.provinces.find(item =>
        (province.id && item.id === province.id) || item.name === province.name);
      if (!provinceEntry) {
        throw new InvalidAddressValueException('province', 'is not present in the active country geography catalog');
      }
      const city = input.location.getCity();
      const cityEntry = provinceEntry.cities.find(item =>
        (city.id && item.id === city.id) || item.name === city.name);
      if (!cityEntry) {
        throw new InvalidAddressValueException('city', 'does not belong to the selected province in the active geography catalog');
      }
    }
  }
}
