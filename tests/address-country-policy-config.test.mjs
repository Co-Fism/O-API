import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AddressCountryPolicyFileLoader } from '../src/Modules/Address/Infrastructure/Policies/AddressCountryPolicyFileLoader.js';
import { ConfiguredCountryAddressValidationPolicy } from '../src/Modules/Address/Domain/Policies/ConfiguredCountryAddressValidation.policy.js';

function fieldRules({
  postalRequired = false, postalMin = 1, postalMax = 32,
  postalPattern = '^[A-Z0-9][A-Z0-9 -]{0,31}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
  fields: fieldRules({ postalRequired: false, postalMin: 10, postalMax: 10, postalPattern: '^[0-9]{10}

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    fields: fieldRules({ postalRequired: true, postalMin: 5, postalMax: 5, postalPattern: '^[0-9]{5}
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
,
  provinceRequired = false, cityRequired = false,
} = {}) {
  return {
    senderFullName: { required: true, type: 'NAME', minLength: 3, maxLength: 100, pattern: '^.{3,100}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    senderPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    recipientFullName: { required: true, type: 'NAME', minLength: 1, maxLength: 160, pattern: '^.{1,160}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    recipientPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    postalCode: { required: postalRequired, type: 'POSTAL_CODE', minLength: postalMin, maxLength: postalMax, pattern: postalPattern, flags: 'u' },
    label: { required: true, type: 'STRING', minLength: 1, maxLength: 80, pattern: '^.{1,80}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    addressLine: { required: true, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    province: { required: provinceRequired, type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    city: { required: cityRequired, type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    deliveryInstructions: { required: false, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
  };
}

const iran = {
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, provinceRequired: true, cityRequired: true }),
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
,
  provinceRequired = false, cityRequired = false,
} = {}) {
  return {
    senderFullName: { required: true, type: 'NAME', minLength: 3, maxLength: 100, pattern: '^.{3,100}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    senderPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    recipientFullName: { required: true, type: 'NAME', minLength: 1, maxLength: 160, pattern: '^.{1,160}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    recipientPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    postalCode: { required: postalRequired, type: 'POSTAL_CODE', minLength: postalMin, maxLength: postalMax, pattern: postalPattern, flags: 'u' },
    label: { required: true, type: 'STRING', minLength: 1, maxLength: 80, pattern: '^.{1,80}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    addressLine: { required: true, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    province: { required: provinceRequired, type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    city: { required: cityRequired, type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    deliveryInstructions: { required: false, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
  };
}

const iran = {
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
 }),
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
,
  provinceRequired = false, cityRequired = false,
} = {}) {
  return {
    senderFullName: { required: true, type: 'NAME', minLength: 3, maxLength: 100, pattern: '^.{3,100}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    senderPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    recipientFullName: { required: true, type: 'NAME', minLength: 1, maxLength: 160, pattern: '^.{1,160}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    recipientPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    postalCode: { required: postalRequired, type: 'POSTAL_CODE', minLength: postalMin, maxLength: postalMax, pattern: postalPattern, flags: 'u' },
    label: { required: true, type: 'STRING', minLength: 1, maxLength: 80, pattern: '^.{1,80}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    addressLine: { required: true, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    province: { required: provinceRequired, type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    city: { required: cityRequired, type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    deliveryInstructions: { required: false, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
  };
}

const iran = {
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, provinceRequired: true, cityRequired: true }),
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
,
  provinceRequired = false, cityRequired = false,
} = {}) {
  return {
    senderFullName: { required: true, type: 'NAME', minLength: 3, maxLength: 100, pattern: '^.{3,100}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    senderPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    recipientFullName: { required: true, type: 'NAME', minLength: 1, maxLength: 160, pattern: '^.{1,160}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    recipientPhone: { required: true, type: 'PHONE', minLength: 9, maxLength: 16, pattern: '^\\+[1-9][0-9]{7,14}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    postalCode: { required: postalRequired, type: 'POSTAL_CODE', minLength: postalMin, maxLength: postalMax, pattern: postalPattern, flags: 'u' },
    label: { required: true, type: 'STRING', minLength: 1, maxLength: 80, pattern: '^.{1,80}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    addressLine: { required: true, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    province: { required: provinceRequired, type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    city: { required: cityRequired, type: 'STRING', minLength: 1, maxLength: 256, pattern: '^.{1,256}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
    deliveryInstructions: { required: false, type: 'STRING', minLength: 1, maxLength: 500, pattern: '^.{1,500}
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
, flags: 'u' },
  };
}

const iran = {
  countryCode: 'IR', policyVersion: 1, enabled: true,
  postalCode: { required: false, format: 'DIGITS', minLength: 10, maxLength: 10 },
  phone: { mode: 'IR_MOBILE_OR_E164', countryCallingCode: '+98', nationalPrefix: '0', nationalLength: 11 },
  presentation: { language: 'fa', locale: 'fa-IR', direction: 'rtl', addressFormat: ['province', 'city', 'addressLine'] },
  normalization: { unicodeForm: 'NFC', normalizePersianArabicDigits: true, trimWhitespace: true, collapseWhitespace: true },
  geography: { enforceCatalog: true, provinces: [{ id: 'ir-08', name: 'تهران', cities: [{ id: 'ir-08-01', name: 'تهران' }] }] },
  requiredAdministrativeAreas: ['province', 'city'],
};

function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'address-country-policy-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('loads versioned country JSON files and applies the configured default country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.equal(registry.getDefaultCountryCode(), 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  assert.equal(policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
  assert.equal(registry.getConfiguration('IR')?.presentation?.locale, 'fa-IR');
}));

test('loads only enabled policy files and rejects selecting a disabled country', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify({ ...iran, countryCode: 'DE', enabled: false }));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'DE'));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
}));

test('rejects malformed JSON and filename/country mismatches rather than partially loading', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), '{broken');
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
  rmSync(join(directory, 'IR.json'));
  writeFileSync(join(directory, 'DE.json'), JSON.stringify(iran));
  assert.throws(() => AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR'));
}));

test('rejects unknown geography identifiers when catalog enforcement is enabled', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy(iran);
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: 'wrong-province', name: 'تهران' }),
    getCity: () => ({ id: 'wrong-city', name: 'تهران' }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.throws(() => policy.validate({ location, details, buyer: {}, recipient: {} }));
});

test('registry emits metadata-only lifecycle events for policy registration and default changes', () => withDirectory(directory => {
  writeFileSync(join(directory, 'IR.json'), JSON.stringify(iran));
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(directory, 'IR');
  const observed = [];
  registry.onPolicyEvent(event => observed.push(event));
  registry.registerConfiguration({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: false, format: 'ALPHANUMERIC', minLength: 1, maxLength: 12 },
  });
  registry.setDefaultCountryCode('DE');
  assert.deepEqual(observed.map(event => event.type), ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED']);
  assert.ok(observed.every(event => !JSON.stringify(event).includes('0912')));
}));

test('bundled Iran JSON contains the versioned province/city catalog and source attribution', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  assert.equal(configuration?.geography?.provinces.length, 31);
  assert.equal(configuration?.geography?.provinces.reduce((count, province) => count + province.cities.length, 0), 1455);
  assert.equal(configuration?.geography?.enforceCatalog, true);
  assert.equal(configuration?.geography?.source?.license, 'MIT');
  assert.equal(configuration?.geography?.source?.cityCount, 1455);
});

test('national phone normalization is country-configurable and not hard-coded to Iran', () => {
  const policy = new ConfiguredCountryAddressValidationPolicy({
    countryCode: 'DE', policyVersion: 1,
    postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    phone: {
      mode: 'NATIONAL_OR_E164', countryCallingCode: '+49', nationalPrefix: '0',
      nationalMinLength: 10, nationalMaxLength: 12, stripNationalPrefix: true,
    },
  });
  assert.equal(policy.normalizePhone('0151 12345678'), '+4915112345678');
  assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
});

test('Iran policy validates a source-backed province/city pair and normalizes its national phone', () => {
  const registry = AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), 'IR');
  const configuration = registry.getConfiguration('IR');
  const tehran = configuration.geography.provinces.find(province => province.name === 'تهران');
  const tehranCity = tehran.cities.find(city => city.name === 'تهران');
  assert.ok(tehran);
  assert.ok(tehranCity);
  const policy = registry.resolve('IR');
  assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
  const location = {
    getCountryCode: () => 'IR',
    getProvince: () => ({ id: tehran.id, name: tehran.name }),
    getCity: () => ({ id: tehranCity.id, name: tehranCity.name }),
    getDistrict: () => undefined,
    getRegion: () => undefined,
  };
  const details = {
    getAddressLine: () => 'Example Road 1',
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined, getDeliveryInstructions: () => undefined,
  };
  assert.doesNotThrow(() => policy.validate({ location, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
  const mismatchedLocation = {
    ...location,
    getProvince: () => ({ id: 'ir-province-wrong', name: tehran.name }),
  };
  assert.throws(() => policy.validate({ location: mismatchedLocation, details, buyer: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, recipient: { getFullName: () => 'Buyer Person', getPhone: () => '+989123456789' }, label: 'Home' }));
});
