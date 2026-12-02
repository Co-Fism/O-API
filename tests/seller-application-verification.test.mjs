import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SellerBusinessType,
  SellerDocumentKind,
  requiredSellerDocuments,
  validateSellerApplicationProfile,
  validateSellerApplicationDraft,
  isDocumentKindAllowedForBusiness,
} from '../src/Modules/User/SellerApplication/Domain/Policies/SellerApplicationVerification.policy.ts';

const common = { legalName: 'نمونه', storefrontName: 'فروشگاه نمونه', province: 'تهران' };

test('individual profile requires identity front and back', () => {
  const profile = { ...common, businessType: SellerBusinessType.INDIVIDUAL, nationalId: '0123456789' };
  assert.deepEqual(requiredSellerDocuments(profile), [SellerDocumentKind.IDENTITY_FRONT, SellerDocumentKind.IDENTITY_BACK]);
});

test('sole proprietor profile requires identity and business license', () => {
  const profile = { ...common, businessType: SellerBusinessType.SOLE_PROPRIETOR, nationalId: '0123456789' };
  assert.deepEqual(requiredSellerDocuments(profile), [SellerDocumentKind.IDENTITY_FRONT, SellerDocumentKind.IDENTITY_BACK, SellerDocumentKind.BUSINESS_LICENSE]);
});

test('registered company requires registration, official gazette and representative authority', () => {
  const profile = { ...common, businessType: SellerBusinessType.REGISTERED_COMPANY, registrationNumber: '12345', representativeName: 'مدیر نمونه', representativeNationalId: '0123456789' };
  assert.deepEqual(requiredSellerDocuments(profile), [SellerDocumentKind.REPRESENTATIVE_IDENTITY, SellerDocumentKind.COMPANY_REGISTRATION, SellerDocumentKind.OFFICIAL_GAZETTE, SellerDocumentKind.REPRESENTATIVE_AUTHORITY]);
});

test('other legal entity requires establishment and representative authority documents', () => {
  const profile = { ...common, businessType: SellerBusinessType.OTHER_LEGAL_ENTITY, registrationNumber: '12345', representativeName: 'نماینده نمونه', representativeNationalId: '0123456789' };
  assert.deepEqual(requiredSellerDocuments(profile), [SellerDocumentKind.REPRESENTATIVE_IDENTITY, SellerDocumentKind.LEGAL_ESTABLISHMENT, SellerDocumentKind.REPRESENTATIVE_AUTHORITY]);
});

test('unsupported business type and invalid identity data are rejected', () => {
  assert.throws(() => validateSellerApplicationProfile({ ...common, businessType: 'UNKNOWN' }), /businessType/);
  assert.throws(() => validateSellerApplicationProfile({ ...common, businessType: SellerBusinessType.INDIVIDUAL, nationalId: '123' }), /nationalId/);
});

test('profiles reject unknown fields and malformed identifiers', () => {
  assert.throws(() => validateSellerApplicationProfile({
    ...common, businessType: SellerBusinessType.INDIVIDUAL, nationalId: '1234567890', unexpected: true,
  }), /Unsupported profile field/);
  assert.throws(() => validateSellerApplicationProfile({
    ...common, businessType: SellerBusinessType.INDIVIDUAL, nationalId: '123',
  }), /10-digit nationalId/);
});

test('partial drafts accept incomplete profiles but reject unknown or malformed fields', () => {
  assert.deepEqual(validateSellerApplicationDraft({ businessType: SellerBusinessType.INDIVIDUAL, storefrontName: 'Shop' }), {
    businessType: SellerBusinessType.INDIVIDUAL, storefrontName: 'Shop',
  });
  assert.throws(() => validateSellerApplicationDraft({ privateData: 'unexpected' }), /Unsupported profile field/);
  assert.throws(() => validateSellerApplicationDraft({ city: 42 }), /must be a string/);
});

test('document kinds are restricted to the selected business type', () => {
  const individual = { ...common, businessType: SellerBusinessType.INDIVIDUAL, nationalId: '0123456789' };
  assert.equal(isDocumentKindAllowedForBusiness(individual, SellerDocumentKind.IDENTITY_FRONT), true);
  assert.equal(isDocumentKindAllowedForBusiness(individual, SellerDocumentKind.BUSINESS_LICENSE), false);
});

test('business-specific profile fields cannot cross business types', () => {
  assert.throws(() => validateSellerApplicationProfile({
    ...common,
    businessType: SellerBusinessType.INDIVIDUAL,
    nationalId: '0123456789',
    registrationNumber: '12345',
  }), /not allowed for business type/);
  assert.throws(() => validateSellerApplicationProfile({
    ...common,
    businessType: SellerBusinessType.REGISTERED_COMPANY,
    registrationNumber: '12345',
    representativeName: 'مدیر نمونه',
    representativeNationalId: '0123456789',
    licenseNumber: 'LICENSE-1',
  }), /not allowed for business type/);
});
