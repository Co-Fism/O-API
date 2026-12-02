export enum SellerBusinessType {
  INDIVIDUAL = 'INDIVIDUAL',
  SOLE_PROPRIETOR = 'SOLE_PROPRIETOR',
  REGISTERED_COMPANY = 'REGISTERED_COMPANY',
  OTHER_LEGAL_ENTITY = 'OTHER_LEGAL_ENTITY',
}

export enum SellerDocumentKind {
  IDENTITY_FRONT = 'IDENTITY_FRONT',
  IDENTITY_BACK = 'IDENTITY_BACK',
  REPRESENTATIVE_IDENTITY = 'REPRESENTATIVE_IDENTITY',
  BUSINESS_LICENSE = 'BUSINESS_LICENSE',
  COMPANY_REGISTRATION = 'COMPANY_REGISTRATION',
  OFFICIAL_GAZETTE = 'OFFICIAL_GAZETTE',
  TAX_REGISTRATION = 'TAX_REGISTRATION',
  LEGAL_ESTABLISHMENT = 'LEGAL_ESTABLISHMENT',
  REPRESENTATIVE_AUTHORITY = 'REPRESENTATIVE_AUTHORITY',
}

export enum SellerDocumentReviewStatus {
  PENDING_SCAN = 'PENDING_SCAN',
  PENDING_REVIEW = 'PENDING_REVIEW',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  SCAN_FAILED = 'SCAN_FAILED',
}

export interface SellerApplicationProfile {
  businessType: SellerBusinessType;
  legalName: string;
  nationalId?: string;
  registrationNumber?: string;
  storefrontName: string;
  province: string;
  city?: string;
  address?: string;
  representativeName?: string;
  representativeNationalId?: string;
  [key: string]: unknown;
}

const REQUIRED_DOCUMENTS: Record<SellerBusinessType, SellerDocumentKind[]> = {
  [SellerBusinessType.INDIVIDUAL]: [
    SellerDocumentKind.IDENTITY_FRONT,
    SellerDocumentKind.IDENTITY_BACK,
  ],
  [SellerBusinessType.SOLE_PROPRIETOR]: [
    SellerDocumentKind.IDENTITY_FRONT,
    SellerDocumentKind.IDENTITY_BACK,
    SellerDocumentKind.BUSINESS_LICENSE,
  ],
  [SellerBusinessType.REGISTERED_COMPANY]: [
    SellerDocumentKind.REPRESENTATIVE_IDENTITY,
    SellerDocumentKind.COMPANY_REGISTRATION,
    SellerDocumentKind.OFFICIAL_GAZETTE,
    SellerDocumentKind.REPRESENTATIVE_AUTHORITY,
  ],
  [SellerBusinessType.OTHER_LEGAL_ENTITY]: [
    SellerDocumentKind.REPRESENTATIVE_IDENTITY,
    SellerDocumentKind.LEGAL_ESTABLISHMENT,
    SellerDocumentKind.REPRESENTATIVE_AUTHORITY,
  ],
};

const COMMON_REQUIRED = ['legalName', 'storefrontName', 'province'] as const;

export function validateSellerApplicationProfile(input: unknown): SellerApplicationProfile {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Profile must be an object.');
  }
  const value = input as Record<string, unknown>;
  if (!Object.values(SellerBusinessType).includes(value.businessType as SellerBusinessType)) {
    throw new Error('A supported businessType is required.');
  }
  for (const key of COMMON_REQUIRED) {
    if (typeof value[key] !== 'string' || !(value[key] as string).trim()) {
      throw new Error(`Profile field "${key}" is required.`);
    }
    if ((value[key] as string).length > 200) {
      throw new Error(`Profile field "${key}" is too long.`);
    }
  }
  const type = value.businessType as SellerBusinessType;
  if (type === SellerBusinessType.INDIVIDUAL && !/^\d{10}$/.test(String(value.nationalId ?? ''))) {
    throw new Error('A valid 10-digit nationalId is required for an individual.');
  }
  if ([SellerBusinessType.REGISTERED_COMPANY, SellerBusinessType.OTHER_LEGAL_ENTITY].includes(type)) {
    if (typeof value.registrationNumber !== 'string' || !value.registrationNumber.trim()) {
      throw new Error('registrationNumber is required for legal entities.');
    }
    if (typeof value.representativeName !== 'string' || !value.representativeName.trim()) {
      throw new Error('representativeName is required for legal entities.');
    }
    if (!/^\d{10}$/.test(String(value.representativeNationalId ?? ''))) {
      throw new Error('A valid representativeNationalId is required for legal entities.');
    }
  }
  if (type === SellerBusinessType.SOLE_PROPRIETOR && !/^\d{10}$/.test(String(value.nationalId ?? ''))) {
    throw new Error('A valid 10-digit nationalId is required for sole proprietors.');
  }
  return value as SellerApplicationProfile;
}

export function requiredSellerDocuments(profile: unknown): SellerDocumentKind[] {
  const validated = validateSellerApplicationProfile(profile);
  return [...REQUIRED_DOCUMENTS[validated.businessType]];
}
