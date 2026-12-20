import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

export type CountryAddressFieldType = 'STRING' | 'NAME' | 'PHONE' | 'POSTAL_CODE' | 'ALPHANUMERIC';

export interface CountryAddressFieldRule {
  readonly required: boolean;
  readonly type: CountryAddressFieldType;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly flags?: string;
  readonly normalize?: {
    readonly trim?: boolean;
    readonly collapseWhitespace?: boolean;
    readonly unicodeForm?: 'NFC' | 'NFKC';
    readonly normalizeDigits?: boolean;
    readonly uppercase?: boolean;
  };
}

const SAFE_FLAGS = new Set(['i', 'u']);

export function validateCountryAddressFieldRule(field: string, rule: CountryAddressFieldRule): void {
  if (!rule || typeof rule !== 'object' || typeof rule.required !== 'boolean' ||
      !['STRING', 'NAME', 'PHONE', 'POSTAL_CODE', 'ALPHANUMERIC'].includes(rule.type)) {
    throw new InvalidAddressValueException('fields.' + field, 'contains an invalid required flag or field type');
  }
  const hardMaximums: Readonly<Record<string, number>> = {
    senderFullName: 100, senderPhone: 16, recipientFullName: 160, recipientPhone: 16,
    postalCode: 128, label: 80, addressLine: 500, street: 500, alley: 500,
    plaque: 500, unit: 500, buildingName: 500, deliveryInstructions: 500,
    province: 256, city: 256, district: 256, region: 256,
  };
  const hardMaximum = hardMaximums[field];
  if (hardMaximum === undefined ||
      (rule.maxLength !== undefined && rule.maxLength > hardMaximum) ||
      (rule.minLength !== undefined && rule.minLength > hardMaximum)) {
    throw new InvalidAddressValueException('fields.' + field, 'exceeds the domain field capacity');
  }
  if ((rule.minLength !== undefined && (!Number.isSafeInteger(rule.minLength) || rule.minLength < 0)) ||
      (rule.maxLength !== undefined && (!Number.isSafeInteger(rule.maxLength) || rule.maxLength < 1 || rule.maxLength > 4096)) ||
      (rule.minLength !== undefined && rule.maxLength !== undefined && rule.minLength > rule.maxLength)) {
    throw new InvalidAddressValueException('fields.' + field, 'contains invalid length bounds');
  }
  if (rule.flags !== undefined && [...rule.flags].some(flag => !SAFE_FLAGS.has(flag)) ||
      (rule.flags !== undefined && new Set(rule.flags).size !== rule.flags.length)) {
    throw new InvalidAddressValueException('fields.' + field + '.flags', 'only unique i and u flags are supported');
  }
  if (['NAME', 'PHONE', 'POSTAL_CODE', 'ALPHANUMERIC'].includes(rule.type) && rule.pattern === undefined) {
    throw new InvalidAddressValueException('fields.' + field + '.pattern', 'is required for this field type');
  }
  if (rule.pattern !== undefined) {
    if (typeof rule.pattern !== 'string' || rule.pattern.length < 1 || rule.pattern.length > 256 ||
        /\\[1-9]|\\k<|\(\?[=!<]|\([^)]*[+*{][^)]*\)[+*{]|\([^)]*\|[^)]*\)[+*{]/u.test(rule.pattern)) {
      throw new InvalidAddressValueException('fields.' + field + '.pattern', 'contains unsupported or potentially unsafe regular-expression constructs');
    }
    try {
      new RegExp(rule.pattern, rule.flags ?? 'u');
    } catch {
      throw new InvalidAddressValueException('fields.' + field + '.pattern', 'is not a valid regular expression');
    }
  }
  if (rule.normalize && (
    (rule.normalize.unicodeForm !== undefined && !['NFC', 'NFKC'].includes(rule.normalize.unicodeForm)) ||
    (rule.normalize.trim !== undefined && typeof rule.normalize.trim !== 'boolean') ||
    (rule.normalize.collapseWhitespace !== undefined && typeof rule.normalize.collapseWhitespace !== 'boolean') ||
    (rule.normalize.normalizeDigits !== undefined && typeof rule.normalize.normalizeDigits !== 'boolean') ||
    (rule.normalize.uppercase !== undefined && typeof rule.normalize.uppercase !== 'boolean')
  )) {
    throw new InvalidAddressValueException('fields.' + field + '.normalize', 'contains unsupported normalization options');
  }
}

export function normalizeCountryAddressField(value: string, rule: CountryAddressFieldRule): string {
  let normalized = value.normalize(rule.normalize?.unicodeForm ?? 'NFC');
  if (rule.normalize?.normalizeDigits) {
    normalized = normalized
      .replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
      .replace(/[٠-٩]/gu, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
  }
  if (rule.normalize?.trim !== false) normalized = normalized.trim();
  if (rule.normalize?.collapseWhitespace !== false) normalized = normalized.replace(/\s+/gu, ' ');
  if (rule.normalize?.uppercase) normalized = normalized.toUpperCase();
  return normalized;
}

export function validateCountryAddressField(
  field: string,
  value: string | undefined,
  rule: CountryAddressFieldRule,
): void {
  if (value === undefined || value === null) {
    if (rule.required) throw new InvalidAddressValueException(field, 'is required by the active country policy');
    return;
  }
  if (typeof value !== 'string') throw new InvalidAddressValueException(field, 'must be a string');
  if (value.length === 0) {
    if (rule.required) throw new InvalidAddressValueException(field, 'is required by the active country policy');
    return;
  }
  if (rule.minLength !== undefined && value.length < rule.minLength) {
    throw new InvalidAddressValueException(field, 'is shorter than the active country policy minimum');
  }
  if (rule.maxLength !== undefined && value.length > rule.maxLength) {
    throw new InvalidAddressValueException(field, 'is longer than the active country policy maximum');
  }
  if (rule.pattern !== undefined && !new RegExp(rule.pattern, rule.flags ?? 'u').test(value)) {
    throw new InvalidAddressValueException(field, 'does not match the active country regular-expression policy');
  }
}
