import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import { CountryCode } from '../ValueObjects/CountryCode.vo.js';
import type { AddressDetails } from '../ValueObjects/AddressDetails.vo.js';
import type { BuyerIdentity } from '../ValueObjects/BuyerIdentity.vo.js';
import type { RecipientIdentity } from '../ValueObjects/RecipientIdentity.vo.js';
import type { AddressValidationPolicy } from './AddressValidationPolicy.js';

export type AddressAdministrativeArea = 'province' | 'city' | 'district' | 'region';
export type AddressDetailField = 'street' | 'alley' | 'plaque' | 'unit' | 'buildingName';
export type AddressPolicyField =
  | 'senderFullName' | 'senderPhone' | 'recipientFullName' | 'recipientPhone'
  | 'province' | 'city' | 'district' | 'region'
  | 'addressLine' | 'street' | 'alley' | 'plaque' | 'unit' | 'buildingName'
  | 'deliveryInstructions' | 'postalCode';

export interface CountryAddressFieldRule {
  readonly required: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  /** A bounded, policy-owned regular expression. Never supplied by an API request. */
  readonly regex?: string;
  readonly flags?: string;
}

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
    readonly datasetVersion?: number;
    readonly enforceCatalog: boolean;
    readonly provinceLabel?: string;
    readonly cityLabel?: string;
    readonly districtLabel?: string;
    readonly provinces: readonly CountryGeographicProvince[];
    readonly source?: CountryGeographicSource;
  };
  readonly requiredAdministrativeAreas?: readonly AddressAdministrativeArea[];
  readonly requiredDetails?: readonly AddressDetailField[];
  /** Per-field requiredness and validation. When present, this is authoritative for listed fields. */
  readonly fields?: Readonly<Partial<Record<AddressPolicyField, CountryAddressFieldRule>>>;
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
  private readonly fieldRegexes = new Map<AddressPolicyField, RegExp>();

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

    const allowedPolicyFields: readonly AddressPolicyField[] = [
      'senderFullName', 'senderPhone', 'recipientFullName', 'recipientPhone',
      'province', 'city', 'district', 'region', 'addressLine', 'street', 'alley',
      'plaque', 'unit', 'buildingName', 'deliveryInstructions', 'postalCode',
    ];
    if (config.fields !== undefined && (!config.fields || typeof config.fields !== 'object' || Array.isArray(config.fields))) {
      throw new InvalidAddressValueException('fields', 'must be an object keyed by supported address fields');
    }
    if (config.fields) {
      for (const requiredField of ['senderFullName', 'senderPhone', 'province', 'city', 'addressLine'] as const) {
        if (config.fields[requiredField]?.required !== true) {
          throw new InvalidAddressValueException('fields.' + requiredField, 'must be required by the Address identity and delivery contract');
        }
      }
    }
    for (const [rawField, rawRule] of Object.entries(config.fields ?? {})) {
      const field = rawField as AddressPolicyField;
      if (!allowedPolicyFields.includes(field) || !rawRule || typeof rawRule !== 'object' ||
          typeof rawRule.required !== 'boolean') {
        throw new InvalidAddressValueException('fields.' + rawField, 'contains an unsupported field or invalid required flag');
      }
      if ((rawRule.minLength !== undefined && (!Number.isSafeInteger(rawRule.minLength) || rawRule.minLength < 0 || rawRule.minLength > 500)) ||
          (rawRule.maxLength !== undefined && (!Number.isSafeInteger(rawRule.maxLength) || rawRule.maxLength < 1 || rawRule.maxLength > 500)) ||
          (rawRule.minLength !== undefined && rawRule.maxLength !== undefined && rawRule.minLength > rawRule.maxLength)) {
        throw new InvalidAddressValueException('fields.' + rawField, 'contains invalid length bounds');
      }
      if (rawRule.regex !== undefined) {
        const flags = rawRule.flags ?? 'u';
        if (typeof rawRule.regex !== 'string' || rawRule.regex.length === 0 || rawRule.regex.length > 256 ||
            typeof flags !== 'string' || !/^(?:i?u?|u?i?)$/.test(flags) || new Set(flags).size !== flags.length ||
            /\\(?:[1-9]|[kg]<)|\(\?[=!<]|\([^)]*(?:[+*]|\{\d|\|)[^)]*\)(?:[+*]|\{)/u.test(rawRule.regex)) {
          throw new InvalidAddressValueException('fields.' + rawField + '.regex', 'is invalid or exceeds the safe regular-expression subset');
        }
        try {
          this.fieldRegexes.set(field, new RegExp(rawRule.regex, flags));
        } catch {
          throw new InvalidAddressValueException('fields.' + rawField + '.regex', 'is not a valid regular expression');
        }
      } else if (rawRule.flags !== undefined) {
        throw new InvalidAddressValueException('fields.' + rawField + '.flags', 'requires a regex value');
      }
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
      if ((config.geography.datasetVersion !== undefined && (!Number.isSafeInteger(config.geography.datasetVersion) || config.geography.datasetVersion < 1)) ||
          typeof config.geography.enforceCatalog !== 'boolean' || !Array.isArray(config.geography.provinces)) {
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
        provinces: Object.freeze(config.geography.provinces.map(province => Object.freeze({
          ...province,
          cities: Object.freeze(province.cities.map(city => Object.freeze({ ...city }))),
        }))),
      }) } : {}),
      requiredAdministrativeAreas: Object.freeze(areas),
      requiredDetails: Object.freeze(details),
      ...(config.fields ? { fields: Object.freeze(Object.fromEntries(Object.entries(config.fields).map(([key, value]) => [key, Object.freeze({ ...value })])) as NonNullable<CountryAddressPolicyConfiguration['fields']>) } : {}),
    });
  }

  getConfiguration(): CountryAddressPolicyConfiguration {
    return structuredClone(this.config);
  }

  normalizePhone(value: string): string {
    const phonePolicy = this.config.phone ?? { mode: 'E164' as const };
    const source = phonePolicy.normalizeDigits === false ? value : asciiDigits(value);
    const normalized = source.trim().replace(/[\s().-]/gu, '');
    if (phonePolicy.mode !== 'E164') {
      const minLength = phonePolicy.nationalMinLength ?? phonePolicy.nationalLength;
      const maxLength = phonePolicy.nationalMaxLength ?? phonePolicy.nationalLength;
      if (phonePolicy.countryCallingCode && minLength && maxLength &&
          /^\d+$/.test(normalized) && normalized.length >= minLength && normalized.length <= maxLength) {
        let nationalNumber = normalized;
        if (phonePolicy.stripNationalPrefix !== false && phonePolicy.nationalPrefix &&
            nationalNumber.startsWith(phonePolicy.nationalPrefix)) {
          nationalNumber = nationalNumber.slice(phonePolicy.nationalPrefix.length);
        }
        const e164 = phonePolicy.countryCallingCode + nationalNumber;
        if (/^\+[1-9][0-9]{7,14}$/.test(e164)) return e164;
      }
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

  private validateConfiguredField(field: AddressPolicyField, value: string | undefined): void {
    const rule = this.config.fields?.[field];
    if (!rule) return;
    const candidate = value?.trim() ?? '';
    if (!candidate) {
      if (rule.required) throw new InvalidAddressValueException(field, 'is required by the active country policy');
      return;
    }
    if ((rule.minLength !== undefined && candidate.length < rule.minLength) ||
        (rule.maxLength !== undefined && candidate.length > rule.maxLength)) {
      throw new InvalidAddressValueException(field, 'does not satisfy the active country length policy');
    }
    const expression = this.fieldRegexes.get(field);
    if (expression && !expression.test(candidate)) {
      throw new InvalidAddressValueException(field, 'does not match the active country regular-expression policy');
    }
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
      if (this.config.fields?.[field]) continue;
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
      if (this.config.fields?.[field]) continue;
      if (!details[field]?.trim()) {
        throw new InvalidAddressValueException(field, 'is required by the active country policy');
      }
    }

    const postalCode = input.postalCode?.getValue();
    if (this.config.fields) {
      const policyFieldValues: Partial<Record<AddressPolicyField, string | undefined>> = {};
      const buyer = input.buyer as BuyerIdentity | undefined;
      const recipient = input.recipient as RecipientIdentity | undefined;
      const details = input.details as AddressDetails;
      const hasDetailGetter = (method: string): boolean =>
        typeof (details as unknown as Record<string, unknown>)[method] === 'function';
      const readDetail = (method: string): string | undefined => {
        const getter = (details as unknown as Record<string, unknown>)[method];
        return typeof getter === 'function'
          ? (getter as () => string | undefined).call(details)
          : undefined;
      };
      if (this.config.fields.senderFullName && typeof buyer?.getFullName === 'function') {
        policyFieldValues.senderFullName = buyer.getFullName();
      }
      if (this.config.fields.senderPhone && typeof buyer?.getPhone === 'function') {
        policyFieldValues.senderPhone = buyer.getPhone();
      }
      if (this.config.fields.recipientFullName && typeof recipient?.getFullName === 'function') {
        policyFieldValues.recipientFullName = recipient.getFullName();
      }
      if (this.config.fields.recipientPhone && typeof recipient?.getPhone === 'function') {
        policyFieldValues.recipientPhone = recipient.getPhone();
      }
      if (this.config.fields.province) policyFieldValues.province = input.location.getProvince().name;
      if (this.config.fields.city) policyFieldValues.city = input.location.getCity().name;
      if (this.config.fields.district) policyFieldValues.district = input.location.getDistrict()?.name;
      if (this.config.fields.region) policyFieldValues.region = input.location.getRegion()?.name;
      if (this.config.fields.addressLine && hasDetailGetter('getAddressLine')) policyFieldValues.addressLine = readDetail('getAddressLine');
      if (this.config.fields.street && hasDetailGetter('getStreet')) policyFieldValues.street = readDetail('getStreet');
      if (this.config.fields.alley && hasDetailGetter('getAlley')) policyFieldValues.alley = readDetail('getAlley');
      if (this.config.fields.plaque && hasDetailGetter('getPlaque')) policyFieldValues.plaque = readDetail('getPlaque');
      if (this.config.fields.unit && hasDetailGetter('getUnit')) policyFieldValues.unit = readDetail('getUnit');
      if (this.config.fields.buildingName && hasDetailGetter('getBuildingName')) policyFieldValues.buildingName = readDetail('getBuildingName');
      if (this.config.fields.deliveryInstructions && hasDetailGetter('getDeliveryInstructions')) policyFieldValues.deliveryInstructions = readDetail('getDeliveryInstructions');
      if (this.config.fields.postalCode) policyFieldValues.postalCode = postalCode;
      const recipientIsBuyer = typeof recipient?.isBuyer === 'function' && recipient.isBuyer();
      const recipientNameUsesBuyerIdentity = typeof recipient?.getFullName === 'function' &&
        typeof buyer?.getFullName === 'function' && recipient.getFullName() === buyer.getFullName();
      const recipientPhoneUsesBuyerIdentity = typeof recipient?.getPhone === 'function' &&
        typeof buyer?.getPhone === 'function' && recipient.getPhone() === buyer.getPhone();
      for (const [field, value] of Object.entries(policyFieldValues)) {
        if ((field === 'recipientFullName' || field === 'recipientPhone') &&
            (recipientIsBuyer ||
             (field === 'recipientFullName' && recipientNameUsesBuyerIdentity) ||
             (field === 'recipientPhone' && recipientPhoneUsesBuyerIdentity))) continue;
        this.validateConfiguredField(field as AddressPolicyField, value);
      }
    }
    if (!this.config.fields?.postalCode && this.config.postalCode.required && postalCode === undefined) {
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
        province.id ? item.id === province.id : item.name === province.name);
      if (!provinceEntry) {
        throw new InvalidAddressValueException('province', 'is not present in the active country geography catalog');
      }
      const city = input.location.getCity();
      const cityEntry = provinceEntry.cities.find(item =>
        city.id ? item.id === city.id : item.name === city.name);
      if (!cityEntry) {
        throw new InvalidAddressValueException('city', 'does not belong to the selected province in the active geography catalog');
      }
    }
  }
}
