import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SellerBusinessType,
  SellerDocumentKind,
  requiredSellerDocuments,
  validateSellerApplicationProfile,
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
