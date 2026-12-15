import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AddressCountryPolicyFileLoader } from '../src/Modules/Address/Infrastructure/Policies/AddressCountryPolicyFileLoader.js';
import { ConfiguredCountryAddressValidationPolicy } from '../src/Modules/Address/Domain/Policies/ConfiguredCountryAddressValidation.policy.js';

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
    getStreet: () => undefined, getAlley: () => undefined, getPlaque: () => undefined,
    getUnit: () => undefined, getBuildingName: () => undefined,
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
