import test from 'node:test';
import assert from 'node:assert/strict';
import { CountryCode } from '../src/Modules/Address/Domain/ValueObjects/CountryCode.vo.ts';
import { IranAddressValidationPolicy } from '../src/Modules/Address/Domain/Policies/IranAddressValidation.policy.ts';
import { AddressCountryPolicyRegistry } from '../src/Modules/Address/Domain/Policies/AddressCountryPolicyRegistry.ts';
import { PersonName } from '../src/Modules/Address/Domain/ValueObjects/PersonName.vo.ts';
import { ContactPhone } from '../src/Modules/Address/Domain/ValueObjects/ContactPhone.vo.ts';
import { BuyerIdentity } from '../src/Modules/Address/Domain/ValueObjects/BuyerIdentity.vo.ts';
import { RecipientIdentity } from '../src/Modules/Address/Domain/ValueObjects/RecipientIdentity.vo.ts';
import { CountryPostalCode } from '../src/Modules/Address/Domain/ValueObjects/CountryPostalCode.vo.ts';
import { AddressLocation } from '../src/Modules/Address/Domain/ValueObjects/AddressLocation.vo.ts';
import { AddressDetails } from '../src/Modules/Address/Domain/ValueObjects/AddressDetails.vo.ts';
import { InvalidAddressValueException } from '../src/Modules/Address/Domain/Exceptions/InvalidAddressValue.exception.ts';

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

test('Iranian postal digits normalize in the value object and the Iran policy enforces exactly ten digits', () => {
    const validPostalCode = CountryPostalCode.create('IR', '۱۲۳۴۵۶۷۸۹۰');
    assert.equal(validPostalCode.getValue(), '1234567890');
    assert.equal(CountryPostalCode.create('IR', '١٢٣٤٥٦٧٨٩٠').getValue(), '1234567890');

    const location = AddressLocation.create({
        countryCode: 'IR',
        province: { name: 'تهران' },
        city: { name: 'تهران' },
    });
    const details = AddressDetails.create({ addressLine: 'خیابان نمونه' });
    const buyer = BuyerIdentity.create({ fullName: 'Buyer Name', phone: '+989123456789' });
    const recipient = RecipientIdentity.sameAsBuyer(buyer);
    const policy = new IranAddressValidationPolicy();

    assert.equal(policy.policyVersion, 1);
    assert.equal(policy.normalizePhone('۰۹۱۲۳۴۵۶۷۸۹'), '+989123456789');
    assert.equal(policy.normalizePhone('+4915112345678'), '+4915112345678');
    assert.doesNotThrow(() => policy.validate({ location, details, postalCode: validPostalCode, buyer, recipient }));
    assert.throws(() => policy.validate({
        location,
        details,
        postalCode: CountryPostalCode.create('IR', '12345'),
        buyer,
        recipient,
    }), InvalidAddressValueException);
});

test('only Iran is enabled by default; international countries require an explicit versioned policy', () => {
    const registry = new AddressCountryPolicyRegistry();
    assert.equal(registry.getDefaultCountryCode(), 'IR');
    assert.deepEqual(registry.listRegisteredCountryCodes(), ['IR']);
    assert.throws(() => registry.resolve('DE'), InvalidAddressValueException);

    registry.registerConfiguration({
        countryCode: 'DE', policyVersion: 1,
        postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    });
    assert.equal(registry.resolve('DE').policyVersion, 1);
    assert.deepEqual(registry.getConfiguration('DE')?.postalCode, {
        required: true, format: 'DIGITS', minLength: 5, maxLength: 5,
    });
    assert.deepEqual(registry.listRegisteredCountryCodes(), ['DE', 'IR']);
    assert.throws(
        () => registry.registerConfiguration({
            countryCode: 'DE', policyVersion: 1,
            postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
        }),
        InvalidAddressValueException,
    );
    assert.doesNotThrow(() => registry.registerConfiguration({
        countryCode: 'DE', policyVersion: 2,
        postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
    }));
    registry.setDefaultCountryCode('DE');
    assert.equal(registry.getDefaultCountryCode(), 'DE');
    assert.throws(() => registry.setDefaultCountryCode('CA'), InvalidAddressValueException);

    registry.registerConfiguration({
        countryCode: 'IR',
        policyVersion: 2,
        postalCode: { required: true, format: 'DIGITS', minLength: 10, maxLength: 10 },
    });
    assert.equal(registry.resolve('IR').policyVersion, 2);
    assert.throws(() => registry.disableCountryPolicy('DE', 2), InvalidAddressValueException);
    registry.disableCountryPolicy('IR', 2);
    assert.throws(() => registry.resolve('IR'), InvalidAddressValueException);
});

test('non-Iranian postal codes use country-aware generic validation', () => {
    assert.equal(CountryPostalCode.create('DE', '10115').getValue(), '10115');
    assert.equal(CountryPostalCode.create('CA', 'K1A 0B1').getValue(), 'K1A 0B1');
    assert.throws(() => CountryPostalCode.create('DE', '!!!'), InvalidAddressValueException);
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


test('owner-configured international policies enforce configured postal and geography rules', () => {
    const registry = new AddressCountryPolicyRegistry();
    registry.registerConfiguration({
        countryCode: 'DE',
        policyVersion: 1,
        postalCode: { required: true, format: 'DIGITS', minLength: 5, maxLength: 5 },
        requiredAdministrativeAreas: ['province', 'city'],
        requiredDetails: ['street'],
    });
    const policy = registry.resolve('DE');
    const location = AddressLocation.create({
        countryCode: 'DE',
        province: { name: 'Hamburg' },
        city: { name: 'Hamburg' },
    });
    const details = AddressDetails.create({ addressLine: 'Example 10', street: 'Example' });
    const buyer = BuyerIdentity.create({ fullName: 'Buyer Name', phone: '+4915112345678' });
    const recipient = RecipientIdentity.sameAsBuyer(buyer);

    assert.throws(() => policy.validate({ location, details, buyer, recipient }), InvalidAddressValueException);
    assert.throws(() => policy.validate({
        location, details, buyer, recipient,
        postalCode: CountryPostalCode.create('DE', '12A45'),
    }), InvalidAddressValueException);
    assert.doesNotThrow(() => policy.validate({
        location, details, buyer, recipient,
        postalCode: CountryPostalCode.create('DE', '20095'),
    }));
});


test('country-neutral postal value object supports policy-configured lengths up to 32 characters', () => {
    const value = 'ABCDE-12345-FGHIJ-67890-KLMNO-12';
    assert.equal(value.length, 32);
    assert.equal(CountryPostalCode.create('CA', value).getValue(), value);
});
