export enum SellerBusinessType {
  INDIVIDUAL = 'INDIVIDUAL',
  SOLE_PROPRIETOR = 'SOLE_PROPRIETOR',
  REGISTERED_COMPANY = 'REGISTERED_COMPANY',
  OTHER_LEGAL_ENTITY = 'OTHER_LEGAL_ENTITY',
}
export enum SellerDocumentKind {
  IDENTITY_FRONT = 'IDENTITY_FRONT', IDENTITY_BACK = 'IDENTITY_BACK',
  REPRESENTATIVE_IDENTITY = 'REPRESENTATIVE_IDENTITY', BUSINESS_LICENSE = 'BUSINESS_LICENSE',
  COMPANY_REGISTRATION = 'COMPANY_REGISTRATION', OFFICIAL_GAZETTE = 'OFFICIAL_GAZETTE',
  TAX_REGISTRATION = 'TAX_REGISTRATION', LEGAL_ESTABLISHMENT = 'LEGAL_ESTABLISHMENT',
  REPRESENTATIVE_AUTHORITY = 'REPRESENTATIVE_AUTHORITY', OTHER = 'OTHER',
}
export enum SellerDocumentReviewStatus {
  PENDING_SCAN = 'PENDING_SCAN', PREVIEW = 'PREVIEW', PENDING_REVIEW = 'PENDING_REVIEW',
  APPROVED = 'APPROVED', REJECTED = 'REJECTED', SCAN_FAILED = 'SCAN_FAILED',
}
export interface SellerApplicationProfileBase {
  legalName: string;
  storefrontName: string;
  province: string;
  city?: string;
  address?: string;
  taxNumber?: string;
}

export type SellerApplicationProfile =
  | (SellerApplicationProfileBase & {
      businessType: SellerBusinessType.INDIVIDUAL;
      nationalId: string;
      registrationNumber?: never;
      representativeName?: never;
      representativeNationalId?: never;
      licenseNumber?: never;
    })
  | (SellerApplicationProfileBase & {
      businessType: SellerBusinessType.SOLE_PROPRIETOR;
      nationalId: string;
      licenseNumber?: string;
      registrationNumber?: never;
      representativeName?: never;
      representativeNationalId?: never;
    })
  | (SellerApplicationProfileBase & {
      businessType: SellerBusinessType.REGISTERED_COMPANY;
      registrationNumber: string;
      representativeName: string;
      representativeNationalId: string;
      nationalId?: string;
      licenseNumber?: never;
    })
  | (SellerApplicationProfileBase & {
      businessType: SellerBusinessType.OTHER_LEGAL_ENTITY;
      registrationNumber: string;
      representativeName: string;
      representativeNationalId: string;
      nationalId?: string;
      licenseNumber?: never;
    });
const PROFILE_FIELDS = new Set([
  'businessType','legalName','storefrontName','province','nationalId','registrationNumber',
  'representativeName','representativeNationalId','city','address','taxNumber','licenseNumber',
]);
const REQUIRED_DOCUMENTS: Record<SellerBusinessType, readonly SellerDocumentKind[]> = {
  [SellerBusinessType.INDIVIDUAL]: [SellerDocumentKind.IDENTITY_FRONT, SellerDocumentKind.IDENTITY_BACK],
  [SellerBusinessType.SOLE_PROPRIETOR]: [SellerDocumentKind.IDENTITY_FRONT, SellerDocumentKind.IDENTITY_BACK, SellerDocumentKind.BUSINESS_LICENSE],
  [SellerBusinessType.REGISTERED_COMPANY]: [SellerDocumentKind.COMPANY_REGISTRATION, SellerDocumentKind.OFFICIAL_GAZETTE, SellerDocumentKind.REPRESENTATIVE_AUTHORITY],
  [SellerBusinessType.OTHER_LEGAL_ENTITY]: [SellerDocumentKind.LEGAL_ESTABLISHMENT, SellerDocumentKind.REPRESENTATIVE_AUTHORITY],
};
const COMMON_REQUIRED = ['legalName','storefrontName','province'] as const;
const COMMON_OPTIONAL = ['city', 'address', 'taxNumber'] as const;
const TYPE_SPECIFIC_FIELDS: Record<SellerBusinessType, readonly string[]> = {
  [SellerBusinessType.INDIVIDUAL]: ['nationalId'],
  [SellerBusinessType.SOLE_PROPRIETOR]: ['nationalId', 'licenseNumber'],
  [SellerBusinessType.REGISTERED_COMPANY]: ['nationalId', 'registrationNumber', 'representativeName', 'representativeNationalId'],
  [SellerBusinessType.OTHER_LEGAL_ENTITY]: ['nationalId', 'registrationNumber', 'representativeName', 'representativeNationalId'],
};
function assertFieldsAllowedForBusinessType(value: Record<string, unknown>, type: SellerBusinessType): void {
  const allowed = new Set<string>(['businessType', ...COMMON_REQUIRED, ...COMMON_OPTIONAL, ...TYPE_SPECIFIC_FIELDS[type]]);
  const invalid = Object.keys(value).find(key => !allowed.has(key) && value[key] !== undefined);
  if (invalid) throw new Error(`Profile field "${invalid}" is not allowed for business type ${type}.`);
}
const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
function assertOptionalString(value: Record<string, unknown>, key: string, max = 500): void {
  if (value[key] !== undefined &&
      (typeof value[key] !== 'string' || (value[key] as string).length > max)) {
    throw new Error(`Profile field "${key}" must be a string no longer than ${max} characters.`);
  }
}
function assertIranianNationalId(value: unknown, field: string): void {
  if (typeof value !== 'string' || !/^\d{10}$/.test(value)) throw new Error(`A valid 10-digit ${field} is required.`);
}
export function validateSellerApplicationProfile(input: unknown): SellerApplicationProfile {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Profile must be an object.');
  const value = input as Record<string, unknown>;
  const unknownFields = Object.keys(value).filter(key => !PROFILE_FIELDS.has(key));
  if (unknownFields.length) throw new Error(`Unsupported profile field: ${unknownFields[0]}.`);
  if (!Object.values(SellerBusinessType).includes(value.businessType as SellerBusinessType)) throw new Error('A supported businessType is required.');
  assertFieldsAllowedForBusinessType(value, value.businessType as SellerBusinessType);
  for (const key of COMMON_REQUIRED) {
    if (!isNonEmptyString(value[key]) || value[key].trim().length > 200) throw new Error(`Profile field "${key}" is required and must not exceed 200 characters.`);
  }
  for (const key of ['nationalId','registrationNumber','representativeName','representativeNationalId','city','address','taxNumber','licenseNumber']) {
    assertOptionalString(value, key, key === 'address' ? 1000 : 200);
  }
  const type = value.businessType as SellerBusinessType;
  if (value.nationalId !== undefined && value.nationalId !== '') assertIranianNationalId(value.nationalId, 'nationalId');
  if (value.representativeNationalId !== undefined && value.representativeNationalId !== '') assertIranianNationalId(value.representativeNationalId, 'representativeNationalId');
  if (type === SellerBusinessType.INDIVIDUAL || type === SellerBusinessType.SOLE_PROPRIETOR) assertIranianNationalId(value.nationalId, 'nationalId');
  if (type === SellerBusinessType.REGISTERED_COMPANY || type === SellerBusinessType.OTHER_LEGAL_ENTITY) {
    if (!isNonEmptyString(value.registrationNumber)) throw new Error('registrationNumber is required for legal entities.');
    if (!isNonEmptyString(value.representativeName)) throw new Error('representativeName is required for legal entities.');
    assertIranianNationalId(value.representativeNationalId, 'representativeNationalId');
  }
  return { ...value } as unknown as SellerApplicationProfile;
}
export function mergeSellerApplicationDraftProfile(
  current: Record<string, unknown>,
  incoming: unknown,
): Partial<SellerApplicationProfile> {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) throw new Error('Profile must be an object.');
  const raw = incoming as Record<string, unknown>;
  const unknownFields = Object.keys(raw).filter(key => !PROFILE_FIELDS.has(key));
  if (unknownFields.length) throw new Error(`Unsupported profile field: ${unknownFields[0]}.`);
  const incomingType = raw.businessType;
  if (incomingType !== undefined && !Object.values(SellerBusinessType).includes(incomingType as SellerBusinessType)) {
    throw new Error('A supported businessType is required.');
  }
  const { businessType: _businessType, ...incomingFields } = raw;
  const previousType = current.businessType as SellerBusinessType | undefined;
  if (incomingType !== undefined && previousType !== incomingType) {
    const allowedIncomingFields: Record<SellerBusinessType, ReadonlySet<string>> = {
      [SellerBusinessType.INDIVIDUAL]: new Set(['nationalId']),
      [SellerBusinessType.SOLE_PROPRIETOR]: new Set(['nationalId', 'licenseNumber']),
      [SellerBusinessType.REGISTERED_COMPANY]: new Set(['nationalId', 'registrationNumber', 'representativeName', 'representativeNationalId']),
      [SellerBusinessType.OTHER_LEGAL_ENTITY]: new Set(['nationalId', 'registrationNumber', 'representativeName', 'representativeNationalId']),
    };
    const allowed = allowedIncomingFields[incomingType as SellerBusinessType];
    for (const field of ['nationalId', 'registrationNumber', 'representativeName', 'representativeNationalId', 'licenseNumber']) {
      if (!allowed.has(field)) delete incomingFields[field];
    }
  }
  const partial = validateSellerApplicationDraft(incomingFields);
  const merged: Record<string, unknown> = {
    ...current,
    ...partial,
    ...(incomingType !== undefined ? { businessType: incomingType } : {}),
  };
  const nextType = merged.businessType as SellerBusinessType | undefined;

  if (nextType) {
    const allowedTypeFields: Record<SellerBusinessType, ReadonlySet<string>> = {
      [SellerBusinessType.INDIVIDUAL]: new Set(['nationalId']),
      [SellerBusinessType.SOLE_PROPRIETOR]: new Set(['nationalId', 'licenseNumber']),
      [SellerBusinessType.REGISTERED_COMPANY]: new Set(['nationalId', 'registrationNumber', 'representativeName', 'representativeNationalId']),
      [SellerBusinessType.OTHER_LEGAL_ENTITY]: new Set(['nationalId', 'registrationNumber', 'representativeName', 'representativeNationalId']),
    };
    const allowed = allowedTypeFields[nextType];
    for (const field of ['nationalId', 'registrationNumber', 'representativeName', 'representativeNationalId', 'licenseNumber']) {
      if (!allowed.has(field)) delete merged[field];
    }
  }

  return validateSellerApplicationDraft(merged);
}

export function validateSellerApplicationDraft(input: unknown): Partial<SellerApplicationProfile> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Profile must be an object.');
  const value = input as Record<string, unknown>;
  const unknownFields = Object.keys(value).filter(key => !PROFILE_FIELDS.has(key));
  if (unknownFields.length) throw new Error(`Unsupported profile field: ${unknownFields[0]}.`);
  if (value.businessType !== undefined && !Object.values(SellerBusinessType).includes(value.businessType as SellerBusinessType)) {
    throw new Error('A supported businessType is required.');
  }
  if (value.businessType !== undefined) assertFieldsAllowedForBusinessType(value, value.businessType as SellerBusinessType);
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'businessType') continue;
    if (typeof raw !== 'string' || raw.length > (key === 'address' ? 1000 : 200)) {
      throw new Error(`Profile field "${key}" must be a string within its length limit.`);
    }
  }
  if (value.nationalId !== undefined && value.nationalId !== '' && !/^\d{10}$/.test(String(value.nationalId))) {
    throw new Error('A valid 10-digit nationalId is required.');
  }
  if (value.representativeNationalId !== undefined && value.representativeNationalId !== '' && !/^\d{10}$/.test(String(value.representativeNationalId))) {
    throw new Error('A valid 10-digit representativeNationalId is required.');
  }
  return { ...value } as Partial<SellerApplicationProfile>;
}

const OPTIONAL_DOCUMENTS: Record<SellerBusinessType, readonly SellerDocumentKind[]> = {
  [SellerBusinessType.INDIVIDUAL]: [SellerDocumentKind.TAX_REGISTRATION, SellerDocumentKind.OTHER],
  [SellerBusinessType.SOLE_PROPRIETOR]: [SellerDocumentKind.TAX_REGISTRATION, SellerDocumentKind.OTHER],
  [SellerBusinessType.REGISTERED_COMPANY]: [SellerDocumentKind.REPRESENTATIVE_IDENTITY, SellerDocumentKind.TAX_REGISTRATION, SellerDocumentKind.OTHER],
  [SellerBusinessType.OTHER_LEGAL_ENTITY]: [SellerDocumentKind.REPRESENTATIVE_IDENTITY, SellerDocumentKind.TAX_REGISTRATION, SellerDocumentKind.OTHER],
};

const DOCUMENT_TITLES: Record<Exclude<SellerDocumentKind, SellerDocumentKind.OTHER>, string> = {
  [SellerDocumentKind.IDENTITY_FRONT]: 'روی کارت ملی',
  [SellerDocumentKind.IDENTITY_BACK]: 'پشت کارت ملی',
  [SellerDocumentKind.REPRESENTATIVE_IDENTITY]: 'مدرک هویتی نماینده',
  [SellerDocumentKind.BUSINESS_LICENSE]: 'پروانه کسب',
  [SellerDocumentKind.COMPANY_REGISTRATION]: 'مدرک ثبت شرکت',
  [SellerDocumentKind.OFFICIAL_GAZETTE]: 'آخرین آگهی روزنامه رسمی',
  [SellerDocumentKind.TAX_REGISTRATION]: 'گواهی ثبت‌نام مالیاتی',
  [SellerDocumentKind.LEGAL_ESTABLISHMENT]: 'مدرک تأسیس شخصیت حقوقی',
  [SellerDocumentKind.REPRESENTATIVE_AUTHORITY]: 'مدرک اختیار یا سمت نماینده',
};

export function sellerDocumentTitle(kind: SellerDocumentKind, customTitle?: string | null): string {
  if (kind === SellerDocumentKind.OTHER) {
    const title = typeof customTitle === 'string' ? customTitle.replace(/[\\u0000-\\u001F\\u007F]/g, ' ').replace(/\\s+/g, ' ').trim() : '';
    if (!title || title.length > 120) throw new Error('A custom title of 1 to 120 characters is required for OTHER documents.');
    return title;
  }
  return DOCUMENT_TITLES[kind as Exclude<SellerDocumentKind, SellerDocumentKind.OTHER>];
}

export function documentKindsForBusinessType(type: SellerBusinessType): SellerDocumentKind[] {
  if (!Object.values(SellerBusinessType).includes(type)) throw new Error('A supported businessType is required.');
  return [...REQUIRED_DOCUMENTS[type], ...OPTIONAL_DOCUMENTS[type]];
}

export function requiredDocumentKindsForBusinessType(type: SellerBusinessType): SellerDocumentKind[] {
  if (!Object.values(SellerBusinessType).includes(type)) throw new Error('A supported businessType is required.');
  return [...REQUIRED_DOCUMENTS[type]];
}

export function requiredSellerDocuments(profile: unknown): SellerDocumentKind[] {
  const validated = validateSellerApplicationProfile(profile);
  return requiredDocumentKindsForBusinessType(validated.businessType);
}
export function isDocumentKindAllowedForBusiness(profile: unknown, documentKind: SellerDocumentKind): boolean {
  const validated = validateSellerApplicationProfile(profile);
  return documentKindsForBusinessType(validated.businessType).includes(documentKind);
}
