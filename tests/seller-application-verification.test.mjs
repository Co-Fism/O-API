import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SellerBusinessType,
  SellerDocumentKind,
  requiredSellerDocuments,
  validateSellerApplicationProfile,
  validateSellerApplicationDraft,
  isDocumentKindAllowedForBusiness,
  mergeSellerApplicationDraftProfile,
  sellerDocumentTitle,
} from '../src/Modules/SellerApplication/PCCSellerApplication/Domain/Policies/SellerApplicationVerification.policy.ts';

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
  assert.deepEqual(requiredSellerDocuments(profile), [SellerDocumentKind.COMPANY_REGISTRATION, SellerDocumentKind.OFFICIAL_GAZETTE, SellerDocumentKind.REPRESENTATIVE_AUTHORITY]);
});

test('other legal entity requires establishment and representative authority documents', () => {
  const profile = { ...common, businessType: SellerBusinessType.OTHER_LEGAL_ENTITY, registrationNumber: '12345', representativeName: 'نماینده نمونه', representativeNationalId: '0123456789' };
  assert.deepEqual(requiredSellerDocuments(profile), [SellerDocumentKind.LEGAL_ESTABLISHMENT, SellerDocumentKind.REPRESENTATIVE_AUTHORITY]);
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


test('changing business type in a draft removes stale fields that are invalid for the new type', () => {
  const current = {
    ...common,
    businessType: SellerBusinessType.SOLE_PROPRIETOR,
    nationalId: '0123456789',
    licenseNumber: 'LICENSE-1',
  };
  const merged = mergeSellerApplicationDraftProfile(current, {
    businessType: SellerBusinessType.INDIVIDUAL,
    legalName: 'نام حقوقی جدید',
    licenseNumber: 'LICENSE-1',
  });
  assert.equal(merged.businessType, SellerBusinessType.INDIVIDUAL);
  assert.equal(merged.legalName, 'نام حقوقی جدید');
  assert.equal(merged.storefrontName, current.storefrontName);
  assert.equal(merged.province, current.province);
  assert.equal(merged.nationalId, current.nationalId);
  assert.equal('licenseNumber' in merged, false);
});

test('changing from a legal entity to an individual removes all representative and registration fields', () => {
  const current = {
    ...common,
    businessType: SellerBusinessType.REGISTERED_COMPANY,
    nationalId: '0123456789',
    registrationNumber: '12345',
    representativeName: 'مدیر نمونه',
    representativeNationalId: '9876543210',
  };
  const merged = mergeSellerApplicationDraftProfile(current, {
    businessType: SellerBusinessType.INDIVIDUAL,
  });
  for (const key of ['registrationNumber', 'representativeName', 'representativeNationalId', 'licenseNumber']) {
    assert.equal(key in merged, false, key + ' must be removed after a business type change');
  }
});

test('switching to a legal entity preserves common fields but does not fabricate required representative data', () => {
  const current = {
    ...common,
    businessType: SellerBusinessType.INDIVIDUAL,
    nationalId: '0123456789',
  };
  const merged = mergeSellerApplicationDraftProfile(current, {
    businessType: SellerBusinessType.REGISTERED_COMPANY,
  });
  assert.equal(merged.businessType, SellerBusinessType.REGISTERED_COMPANY);
  assert.equal(merged.storefrontName, current.storefrontName);
  assert.equal(merged.nationalId, current.nationalId);
  assert.equal('registrationNumber' in merged, false);
  assert.equal('representativeName' in merged, false);
  assert.equal('representativeNationalId' in merged, false);
});


test('draft saves also repair legacy stale fields for the currently selected business type', () => {
  const current = {
    ...common,
    businessType: SellerBusinessType.INDIVIDUAL,
    nationalId: '0123456789',
    licenseNumber: 'LEGACY-STALE-LICENSE',
  };
  const merged = mergeSellerApplicationDraftProfile(current, { storefrontName: 'Updated Store' });
  assert.equal(merged.storefrontName, 'Updated Store');
  assert.equal('licenseNumber' in merged, false);
});

test('OTHER is an optional titled document and never enters a required-document policy', () => {
  const individual = { ...common, businessType: SellerBusinessType.INDIVIDUAL, nationalId: '0123456789' };
  assert.equal(isDocumentKindAllowedForBusiness(individual, SellerDocumentKind.OTHER), true);
  assert.equal(requiredSellerDocuments(individual).includes(SellerDocumentKind.OTHER), false);
  assert.equal(sellerDocumentTitle(SellerDocumentKind.OTHER, '  مجوز   تکمیلی  '), 'مجوز تکمیلی');
  assert.equal(sellerDocumentTitle(SellerDocumentKind.OTHER, 'عنوان\nمدرک'), 'عنوان مدرک');
  assert.throws(() => sellerDocumentTitle(SellerDocumentKind.OTHER, 'x'.repeat(121)), /120 characters/i);
  assert.throws(() => sellerDocumentTitle(SellerDocumentKind.OTHER, '  '), /custom title/i);
  assert.equal(sellerDocumentTitle(SellerDocumentKind.IDENTITY_FRONT), 'روی کارت ملی');
});

test('legal-entity document policy follows the agreed required and optional split', () => {
  const company = { ...common, businessType: SellerBusinessType.REGISTERED_COMPANY, registrationNumber: '12345', representativeName: 'مدیر', representativeNationalId: '0123456789' };
  const otherEntity = { ...common, businessType: SellerBusinessType.OTHER_LEGAL_ENTITY, registrationNumber: '12345', representativeName: 'نماینده', representativeNationalId: '0123456789' };
  assert.deepEqual(requiredSellerDocuments(company), [
    SellerDocumentKind.COMPANY_REGISTRATION, SellerDocumentKind.OFFICIAL_GAZETTE, SellerDocumentKind.REPRESENTATIVE_AUTHORITY,
  ]);
  assert.deepEqual(requiredSellerDocuments(otherEntity), [
    SellerDocumentKind.LEGAL_ESTABLISHMENT, SellerDocumentKind.REPRESENTATIVE_AUTHORITY,
  ]);
  assert.equal(isDocumentKindAllowedForBusiness(company, SellerDocumentKind.REPRESENTATIVE_IDENTITY), true);
  assert.equal(isDocumentKindAllowedForBusiness(otherEntity, SellerDocumentKind.REPRESENTATIVE_IDENTITY), true);
});
