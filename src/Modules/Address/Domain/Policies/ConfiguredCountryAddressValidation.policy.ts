import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import { CountryCode } from '../ValueObjects/CountryCode.vo.js';
import type { AddressLocation } from '../ValueObjects/AddressLocation.vo.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';
import { normalizeCountryAddressField, validateCountryAddressField, validateCountryAddressFieldRule, type CountryAddressFieldRule } from './CountryAddressFieldPolicy.js';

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

export interface CountryGeographicSource {
  readonly repository: string;
  readonly commit: string;
  readonly file: string;
  readonly sourceUrl: string;
  readonly license: string;
  readonly copyright: string;
  readonly provinceCount: number;
  readonly cityCount: number;
  readonly upstreamLastCommitAt?: string;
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
    readonly mode: 'E164' | 'NATIONAL_OR_E164' | 'IR_MOBILE_OR_E164';
    readonly countryCallingCode?: string;
    readonly nationalPrefix?: string;
    readonly nationalLength?: number;
    readonly nationalMinLength?: number;
    readonly nationalMaxLength?: number;
    readonly stripNationalPrefix?: boolean;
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
    readonly provinces?: readonly CountryGeographicProvince[];
    readonly datasetFile?: string;
    readonly datasetVersion?: number;
    readonly source?: CountryGeographicSource;
  };
  readonly requiredAdministrativeAreas?: readonly AddressAdministrativeArea[];
  readonly requiredDetails?: readonly AddressDetailField[];
  /** Per-field required/type/length/regex/normalization rules supplied by country JSON. */
  readonly fields?: Readonly<Record<string, CountryAddressFieldRule>>;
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
        postal.minLength < 1 || postal.maxLength > 128 || postal.minLength > postal.maxLength) {
      throw new InvalidAddressValueException('postalCodePolicy', 'contains invalid format or length bounds');
    }

    const phone = config.phone ?? { mode: 'E164' as const };
    if (!['E164', 'NATIONAL_OR_E164', 'IR_MOBILE_OR_E164'].includes(phone.mode) ||
        (phone.normalizeDigits !== undefined && typeof phone.normalizeDigits !== 'boolean') ||
        (phone.stripNationalPrefix !== undefined && typeof phone.stripNationalPrefix !== 'boolean')) {
      throw new InvalidAddressValueException('phonePolicy', 'contains an unsupported phone mode or option');
    }
    const nationalMinLength = phone.nationalMinLength ?? phone.nationalLength;
    const nationalMaxLength = phone.nationalMaxLength ?? phone.nationalLength;
    if (phone.mode !== 'E164' &&
        (typeof phone.countryCallingCode !== 'string' || !/^\+[1-9][0-9]{0,2}$/.test(phone.countryCallingCode) ||
         !Number.isSafeInteger(nationalMinLength) || !Number.isSafeInteger(nationalMaxLength) ||
         nationalMinLength! < 4 || nationalMaxLength! > 15 || nationalMinLength! > nationalMaxLength! ||
         (phone.nationalPrefix !== undefined && !/^\d{1,4}$/.test(phone.nationalPrefix)) ||
         (phone.mode === 'IR_MOBILE_OR_E164' && !phone.nationalPrefix))) {
      throw new InvalidAddressValueException('phonePolicy', 'national phone configuration is incomplete or invalid');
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

    if (config.fields !== undefined) {
      if (!config.fields || typeof config.fields !== 'object' || Array.isArray(config.fields)) {
        throw new InvalidAddressValueException('fields', 'must be an object keyed by supported address field names');
      }
      const allowedFields = new Set([
        'senderFullName', 'senderPhone', 'recipientFullName', 'recipientPhone',
        'postalCode', 'label', 'addressLine', 'street', 'alley', 'plaque',
        'unit', 'buildingName', 'deliveryInstructions', 'province', 'city',
        'district', 'region',
      ]);
      const senderNameRule = config.fields.senderFullName;
      const senderPhoneRule = config.fields.senderPhone;
      const labelRule = config.fields.label;
      const addressLineRule = config.fields.addressLine;
      if (!senderNameRule || !senderNameRule.required || senderNameRule.type !== 'NAME' ||
          !senderPhoneRule || !senderPhoneRule.required || senderPhoneRule.type !== 'PHONE') {
        throw new InvalidAddressValueException('fields', 'senderFullName and senderPhone must both be required NAME/PHONE fields');
      }
      if (!labelRule || !labelRule.required || labelRule.type !== 'STRING' ||
          !addressLineRule || !addressLineRule.required || addressLineRule.type !== 'STRING') {
        throw new InvalidAddressValueException('fields', 'label and addressLine must be required STRING fields');
      }
      if (config.fields.postalCode &&
          (config.fields.postalCode.type !== 'POSTAL_CODE' || config.fields.postalCode.required !== postal.required ||
           config.fields.postalCode.minLength !== postal.minLength || config.fields.postalCode.maxLength !== postal.maxLength)) {
        throw new InvalidAddressValueException('fields.postalCode', 'must be POSTAL_CODE and match postalCode required/minLength/maxLength');
      }
      for (const [field, rule] of Object.entries(config.fields)) {
        if (!allowedFields.has(field)) {
          throw new InvalidAddressValueException('fields.' + field, 'is not a supported address field');
        }
        validateCountryAddressFieldRule(field, rule);
      }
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

    if (config.geography?.enforceCatalog &&
        (config.fields?.province?.required !== true || config.fields?.city?.required !== true)) {
      throw new InvalidAddressValueException('fields.province/city', 'must be required when geography.enforceCatalog is enabled');
    }

    if (config.geography) {
      if (typeof config.geography.enforceCatalog !== 'boolean' || !Array.isArray(config.geography.provinces) ||
          (config.geography.datasetVersion !== undefined && (!Number.isSafeInteger(config.geography.datasetVersion) || config.geography.datasetVersion < 1))) {
        throw new InvalidAddressValueException('geography', 'must include enforceCatalog and a provinces array');
      }
      const provinceIds = new Set<string>();
      const allCityIds = new Set<string>();
      let cityCount = 0;
      for (const province of config.geography.provinces) {
        if (!province || typeof province.id !== 'string' || !province.id.trim() ||
            typeof province.name !== 'string' || !province.name.trim() ||
            !Array.isArray(province.cities) || provinceIds.has(province.id)) {
          throw new InvalidAddressValueException('geography.provinces', 'contains an invalid or duplicate province');
        }
        provinceIds.add(province.id);
        for (const city of province.cities) {
          if (!city || typeof city.id !== 'string' || !city.id.trim() ||
              typeof city.name !== 'string' || !city.name.trim() || allCityIds.has(city.id)) {
            throw new InvalidAddressValueException('geography.cities', 'contains an invalid or duplicate city');
          }
          allCityIds.add(city.id);
          cityCount += 1;
        }
      }
      const source = config.geography.source;
      if (source && (
        typeof source.repository !== 'string' || !source.repository.trim() ||
        typeof source.file !== 'string' || !source.file.trim() ||
        typeof source.sourceUrl !== 'string' || !source.sourceUrl.startsWith('https://') ||
        typeof source.license !== 'string' || !source.license.trim() ||
        typeof source.copyright !== 'string' || !source.copyright.trim() ||
        !/^[0-9a-f]{40}$/i.test(source.commit) ||
        !Number.isSafeInteger(source.provinceCount) || source.provinceCount !== provinceIds.size ||
        !Number.isSafeInteger(source.cityCount) || source.cityCount !== cityCount
      )) {
        throw new InvalidAddressValueException('geography.source', 'source metadata does not match the loaded geography catalog');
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
        provinces: Object.freeze(config.geography.provinces!.map(province => Object.freeze({
          ...province,
          cities: Object.freeze(province.cities.map(city => Object.freeze({ ...city }))),
        }))),
      }) } : {}),
      requiredAdministrativeAreas: Object.freeze(areas),
      requiredDetails: Object.freeze(details),
      ...(config.fields ? { fields: Object.freeze(Object.fromEntries(Object.entries(config.fields).map(([field, rule]) => [field, Object.freeze({ ...rule, ...(rule.normalize ? { normalize: Object.freeze({ ...rule.normalize }) } : {}) })]))) } : {}),
    });
  }

  getConfiguration(): CountryAddressPolicyConfiguration {
    return structuredClone(this.config);
  }

  normalizePhone(value: string): string {
    const phonePolicy = this.config.phone ?? { mode: 'E164' as const };
    const source = phonePolicy.normalizeDigits === false ? value : asciiDigits(value);
    const compact = source.trim().replace(/[\s().-]/gu, '');
    let normalizedPhone: string | undefined;
    if (phonePolicy.mode !== 'E164') {
      const minLength = phonePolicy.nationalMinLength ?? phonePolicy.nationalLength;
      const maxLength = phonePolicy.nationalMaxLength ?? phonePolicy.nationalLength;
      if (phonePolicy.countryCallingCode && minLength && maxLength &&
          /^\d+$/.test(compact) && compact.length >= minLength && compact.length <= maxLength) {
        let nationalNumber = compact;
        if (phonePolicy.stripNationalPrefix !== false && phonePolicy.nationalPrefix &&
            nationalNumber.startsWith(phonePolicy.nationalPrefix)) {
          nationalNumber = nationalNumber.slice(phonePolicy.nationalPrefix.length);
        }
        const e164 = phonePolicy.countryCallingCode + nationalNumber;
        if (/^\+[1-9][0-9]{7,14}$/.test(e164)) normalizedPhone = e164;
      }
    }
    if (!normalizedPhone && /^\+[1-9][0-9]{7,14}$/.test(compact)) normalizedPhone = compact;
    if (!normalizedPhone) {
      throw new InvalidAddressValueException('phone', 'does not match the active country phone policy');
    }
    const fieldRule = this.config.fields?.recipientPhone;
    return fieldRule ? normalizeCountryAddressField(normalizedPhone, fieldRule) : normalizedPhone;
  }

  validateField(field: string, value: string | undefined): void {
    const rule = this.config.fields?.[field];
    if (rule) validateCountryAddressField(field, value, rule);
  }

  normalizeField(field: string, value: string): string {
    const rule = this.config.fields?.[field];
    if (rule) return normalizeCountryAddressField(value, rule);
    return this.normalizeText(value);
  }

  normalizeText(value: string): string {
    const normalization = this.config.normalization;
    let normalized = value.normalize(normalization?.unicodeForm ?? 'NFC');
    if (normalization?.trimWhitespace !== false) normalized = normalized.trim();
    if (normalization?.collapseWhitespace !== false) normalized = normalized.replace(/\s+/gu, ' ');
    return normalized;
  }

  normalizePostalCode(value: string): string {
    const fieldRule = this.config.fields?.postalCode;
    const normalization = this.config.normalization;
    if (fieldRule) {
      // Field-level settings override the country-wide defaults; omitted settings inherit them.
      return normalizeCountryAddressField(value, {
        ...fieldRule,
        normalize: {
          unicodeForm: fieldRule.normalize?.unicodeForm ?? normalization?.unicodeForm ?? 'NFC',
          trim: fieldRule.normalize?.trim ?? normalization?.trimWhitespace ?? true,
          collapseWhitespace: fieldRule.normalize?.collapseWhitespace ?? normalization?.collapseWhitespace ?? true,
          normalizeDigits: fieldRule.normalize?.normalizeDigits ??
            this.config.postalCode.normalizeDigits ?? normalization?.normalizePersianArabicDigits ?? false,
          uppercase: fieldRule.normalize?.uppercase ?? (this.config.postalCode.uppercase !== false),
        },
      });
    }
    let normalized = this.config.postalCode.normalizeDigits === false || normalization?.normalizePersianArabicDigits === false ? value : asciiDigits(value);
    normalized = normalized.normalize(normalization?.unicodeForm ?? 'NFC');
    if (normalization?.trimWhitespace !== false) normalized = normalized.trim();
    if (normalization?.collapseWhitespace !== false) normalized = normalized.replace(/\s+/gu, ' ');
    if (this.config.postalCode.uppercase !== false) normalized = normalized.toUpperCase();
    return normalized;
  }

  validateLocation(location: AddressLocation): void {
    if (location.getCountryCode() !== this.countryCode) {
      throw new InvalidAddressValueException('countryCode', 'does not match the configured country policy');
    }
    const areas: Record<AddressAdministrativeArea, { id?: string; name: string } | undefined> = {
      province: location.getProvince(),
      city: location.getCity(),
      district: location.getDistrict(),
      region: location.getRegion(),
    };
    for (const field of this.config.requiredAdministrativeAreas ?? []) {
      if (this.config.fields?.[field]) continue;
      if (!areas[field]?.name.trim()) {
        throw new InvalidAddressValueException(field, 'is required by the active country policy');
      }
    }
    const geography = this.config.geography;
    if (geography?.enforceCatalog) {
      const province = location.getProvince();
      const city = location.getCity();
      if (!province || !city) {
        throw new InvalidAddressValueException(!province ? 'province' : 'city', 'is required when the country geography catalog is enforced');
      }
      const provinceEntry = geography.provinces!.find(item =>
        province.id ? item.id === province.id : item.name === province.name);
      if (!provinceEntry) {
        throw new InvalidAddressValueException('province', 'is not present in the active country geography catalog');
      }
      const cityEntry = provinceEntry.cities.find(item =>
        city.id ? item.id === city.id : item.name === city.name);
      if (!cityEntry) {
        throw new InvalidAddressValueException('city', 'does not belong to the selected province in the active geography catalog');
      }
    }
  }

  validate(input: Parameters<AddressValidationPolicy['validate']>[0]): void {
    this.validateLocation(input.location);

    const details: Record<AddressDetailField, string | undefined> = {
      street: input.details.getStreet(),
      alley: input.details.getAlley(),
      plaque: input.details.getPlaque(),
      unit: input.details.getUnit(),
      buildingName: input.details.getBuildingName(),
    };
    for (const field of this.config.requiredDetails ?? []) {
      if (this.config.fields?.[field]) continue;
      if (!details[field]?.trim()) {
        throw new InvalidAddressValueException(field, 'is required by the active country policy');
      }
    }

    if (this.config.fields) {
      const fieldValues: Readonly<Record<string, string | undefined>> = {
        label: input.label,
        senderFullName: input.buyer.getFullName(),
        senderPhone: input.buyer.getPhone(),
        recipientFullName: input.recipient.getFullName(),
        recipientPhone: input.recipient.getPhone(),
        addressLine: input.details.getAddressLine(),
        street: input.details.getStreet(),
        alley: input.details.getAlley(),
        plaque: input.details.getPlaque(),
        unit: input.details.getUnit(),
        buildingName: input.details.getBuildingName(),
        deliveryInstructions: input.details.getDeliveryInstructions(),
        province: input.location.getProvince()?.name,
        city: input.location.getCity()?.name,
        district: input.location.getDistrict()?.name,
        region: input.location.getRegion()?.name,
      };
      for (const [field, rule] of Object.entries(this.config.fields)) {
        const value = field === 'postalCode'
          ? input.postalCode?.getValue()
          : fieldValues[field];
        validateCountryAddressField(field, value, rule);
      }
    }

    const postalCode = input.postalCode?.getValue();
    if (!this.config.fields?.postalCode && this.config.postalCode.required && postalCode === undefined) {
      throw new InvalidAddressValueException('postalCode', 'is required by the active country policy');
    }
    if (postalCode !== undefined && !this.config.fields?.postalCode) {
      const rule = this.config.postalCode;
      if (postalCode.length < rule.minLength || postalCode.length > rule.maxLength ||
          (rule.format === 'DIGITS' && !/^\d+$/.test(postalCode)) ||
          (rule.format === 'ALPHANUMERIC' && !/^[A-Z0-9][A-Z0-9 -]*$/i.test(postalCode))) {
        throw new InvalidAddressValueException('postalCode', 'does not match the active country policy');
      }
    }


  }
}
