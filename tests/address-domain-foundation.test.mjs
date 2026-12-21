import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { CountryCode } from '../src/Modules/Address/Domain/ValueObjects/CountryCode.vo.ts';
import { AddressCountryPolicyFileLoader } from '../src/Modules/Address/Infrastructure/Policies/AddressCountryPolicyFileLoader.ts';

const loadCountryPolicies = (defaultCountryCode = 'IR') =>
    AddressCountryPolicyFileLoader.loadFromDirectory(resolve(process.cwd(), 'config', 'address-countries'), defaultCountryCode);
import { PersonName } from '../src/Modules/Address/Domain/ValueObjects/PersonName.vo.ts';
import { ContactPhone } from '../src/Modules/Address/Domain/ValueObjects/ContactPhone.vo.ts';
import { BuyerIdentity } from '../src/Modules/Address/Domain/ValueObjects/BuyerIdentity.vo.ts';
import { RecipientIdentity } from '../src/Modules/Address/Domain/ValueObjects/RecipientIdentity.vo.ts';
import { CountryPostalCode } from '../src/Modules/Address/Domain/ValueObjects/CountryPostalCode.vo.ts';
import { AddressLocation } from '../src/Modules/Address/Domain/ValueObjects/AddressLocation.vo.ts';
import { AddressDetails } from '../src/Modules/Address/Domain/ValueObjects/AddressDetails.vo.ts';
import { InvalidAddressValueException } from '../src/Modules/Address/Domain/Exceptions/InvalidAddressValue.exception.ts';
import { Phonenumber } from '../src/Modules/User/Domain/ValueObjects/Phonenumber.vo.ts';

test('country codes are normalized and strictly alpha-2', () => {
    assert.equal(CountryCode.create('ir').getValue(), 'IR');
    assert.throws(() => CountryCode.create('Iran'), InvalidAddressValueException);
    assert.throws(() => CountryCode.create(123), InvalidAddressValueException);
});

test('person names normalize Unicode and whitespace without accepting controls', () => {
    assert.equal(PersonName.create('  Ali   Ahmadi ').getValue(), 'Ali Ahmadi');
    assert.throws(() => PersonName.create('Ali\nAhmadi'), InvalidAddressValueException);
    assert.throws(() => PersonName.create('Ali\tAhmadi'), InvalidAddressValueException);
    assert.throws(() => PersonName.create('  '), InvalidAddressValueException);
    assert.throws(() => PersonName.create(null), InvalidAddressValueException);
});

test('contact phones require E.164 and do not guess a country', () => {
    assert.equal(ContactPhone.create('+989123456789').getValue(), '+989123456789');
    assert.throws(() => ContactPhone.create('09123456789'), InvalidAddressValueException);
});

test('buyer and recipient remain distinct, with an explicit same-as-buyer operation', () => {
    const buyer = BuyerIdentity.create({ fullName: 'Buyer Name', phone: '+989123456789' });
    const recipient = RecipientIdentity.create({
        fullName: 'Recipient Name',
        phone: '+989876543210',
    });
    const sameBuyer = RecipientIdentity.sameAsBuyer(buyer);

    assert.equal(recipient.getFullName(), 'Recipient Name');
    assert.equal(recipient.isBuyer(), false);
    assert.equal(sameBuyer.getFullName(), buyer.getFullName());
    assert.equal(sameBuyer.getPhone(), buyer.getPhone());
    assert.equal(sameBuyer.isBuyer(), true);
});

test('Iranian postal digits normalize in the country policy and enforce ten digits when supplied', () => {
    const policy = loadCountryPolicies().resolve('IR');
    const validPostalCode = CountryPostalCode.create('IR', policy.normalizePostalCode?.('۱۲۳۴۵۶۷۸۹۰'));
    assert.equal(validPostalCode.getValue(), '1234567890');
    assert.equal(policy.normalizePostalCode?.('١٢٣٤٥٦٧٨٩٠'), '1234567890');

    const location = AddressLocation.create({
        countryCode: 'IR',
        province: { name: 'تهران' },
        city: { name: 'تهران' },
    });
    const details = AddressDetails.create({ addressLine: 'خیابان نمونه' });
    const buyer = BuyerIdentity.create({ fullName: 'Buyer Name', phone: '+989123456789' });
    const recipient = RecipientIdentity.sameAsBuyer(buyer);

    assert.equal(policy.policyVersion, 3);
    assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
    assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
    assert.doesNotThrow(() => policy.validate({
        location, details, postalCode: validPostalCode, buyer, recipient, label: 'Home',
    }));
    assert.doesNotThrow(() => policy.validate({
        location, details, buyer, recipient, label: 'Home',
    }));
    assert.throws(() => policy.validate({
        location,
        details,
        postalCode: CountryPostalCode.create('IR', '12345'),
        buyer,
        recipient,
        label: 'Home',
    }), InvalidAddressValueException);
});

test('Iran remains the default while enabled country policies load from versioned JSON files', async () => {
    const registry = loadCountryPolicies();
    const observed = [];
    registry.onPolicyEvent(event => observed.push(event.type));
    assert.equal(registry.getDefaultCountryCode(), 'IR');
    assert.deepEqual(registry.listRegisteredCountryCodes(), ['DE', 'IR']);
    assert.equal(registry.resolve('DE').policyVersion, 1);
    assert.equal(registry.getConfiguration('DE')?.postalCode.required, true);

    const deConfiguration = registry.getConfiguration('DE');
    assert.ok(deConfiguration);
    await registry.registerConfiguration({ ...deConfiguration, policyVersion: 2 });
    assert.equal(registry.resolve('DE').policyVersion, 2);
    await assert.rejects(
        registry.registerConfiguration({ ...deConfiguration, policyVersion: 2 }),
        InvalidAddressValueException,
    );

    await registry.setDefaultCountryCode('DE');
    assert.equal(registry.getDefaultCountryCode(), 'DE');
    await assert.rejects(registry.setDefaultCountryCode('CA'), InvalidAddressValueException);
    await assert.rejects(registry.disableCountryPolicy('DE', 2), InvalidAddressValueException);
    await registry.disableCountryPolicy('IR', 3);
    assert.throws(() => registry.resolve('IR'), InvalidAddressValueException);
    assert.deepEqual(observed, ['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED', 'POLICY_DISABLED']);
});

test('postal value object stays country-neutral while the active JSON policy validates country syntax', () => {
    assert.equal(CountryPostalCode.create('DE', '10115').getValue(), '10115');
    assert.equal(CountryPostalCode.create('CA', 'K1A 0B1').getValue(), 'K1A 0B1');

    const policy = loadCountryPolicies().resolve('DE');
    const location = AddressLocation.create({ countryCode: 'DE', city: { name: 'Hamburg' } });
    const details = AddressDetails.create({ addressLine: 'Example Road 1' });
    const buyer = BuyerIdentity.create({ fullName: 'Buyer Person', phone: '+4915112345678' });
    const recipient = RecipientIdentity.sameAsBuyer(buyer);
    assert.throws(() => policy.validate({
        location, details, buyer, recipient, label: 'Home',
        postalCode: CountryPostalCode.create('DE', '!!!'),
    }), InvalidAddressValueException);
});

test('location keeps stable geographic identifiers separate from labels', () => {
    const location = AddressLocation.create({
        countryCode: 'IR',
        province: { id: 'ir-23', name: 'تهران' },
        city: { id: 'ir-23-01', name: 'تهران' },
        district: { id: 'district-1', name: 'منطقه ۱' },
    });
    assert.equal(location.getCountryCode(), 'IR');
    assert.equal(location.getProvince().id, 'ir-23');
    assert.equal(location.getDistrict()?.name, 'منطقه ۱');
    assert.throws(() => AddressLocation.create({
        countryCode: 'IR',
        province: { name: '' },
        city: { name: 'تهران' },
    }), InvalidAddressValueException);
});

test('address details preserve structured Iranian fields and normalize text', () => {
    const details = AddressDetails.create({
        addressLine: ' تهران، خیابان ولیعصر ',
        street: 'ولیعصر',
        alley: 'کوچه اول',
        plaque: '۱۲',
        unit: '۳',
        buildingName: 'ساختمان نمونه',
    });
    assert.equal(details.getAddressLine(), 'تهران، خیابان ولیعصر');
    assert.equal(details.getPlaque(), '۱۲');
    assert.equal(details.getUnit(), '۳');
    assert.throws(() => AddressDetails.create({ addressLine: ' ' }), InvalidAddressValueException);
});


test('country JSON policy enforces optional geography and required German postal code rules', () => {
    const policy = loadCountryPolicies().resolve('DE');
    const location = AddressLocation.create({
        countryCode: 'DE',
        city: { name: 'Hamburg' },
    });
    const details = AddressDetails.create({ addressLine: 'Example 10', street: 'Example' });
    const buyer = BuyerIdentity.create({ fullName: 'Buyer Name', phone: '+4915112345678' });
    const recipient = RecipientIdentity.sameAsBuyer(buyer);
    const input = { location, details, buyer, recipient, label: 'Home' };

    assert.throws(() => policy.validate(input), InvalidAddressValueException);
    assert.throws(() => policy.validate({
        ...input,
        postalCode: CountryPostalCode.create('DE', '12A45'),
    }), InvalidAddressValueException);
    assert.doesNotThrow(() => policy.validate({
        ...input,
        postalCode: CountryPostalCode.create('DE', '20095'),
    }));
});


test('country-neutral postal value object supports policy-configured lengths up to 32 characters', () => {
    const value = 'ABCDE-12345-FGHIJ-67890-KLMNO-12';
    assert.equal(value.length, 32);
    assert.equal(CountryPostalCode.create('CA', value).getValue(), value);
});


test('User phone identity canonicalizes Iranian national forms and preserves legacy lookup aliases', () => {
    const variants = ['09123456789', '+989123456789', '00989123456789', '989123456789', '۹۱۲۳۴۵۶۷۸۹', '٠٩١٢٣٤٥٦٧٨٩'];
    for (const variant of variants) {
        const phone = Phonenumber.create(variant);
        assert.equal(phone.getValue(), '+989123456789');
        assert.deepEqual(phone.getLookupValues(), [
            '+989123456789',
            '09123456789',
            '989123456789',
            '00989123456789',
            '9123456789',
        ]);
    }
});

test('User phone identity keeps international E.164 values country-neutral and rejects malformed values', () => {
    assert.equal(Phonenumber.create('+4915112345678').getValue(), '+4915112345678');
    assert.deepEqual(Phonenumber.create('+4915112345678').getLookupValues(), ['+4915112345678']);
    for (const invalid of ['', '12345678', '+0123456789', '+123', '+12345678901234567', '09-ABC']) {
        assert.throws(() => Phonenumber.create(invalid));
    }
});
