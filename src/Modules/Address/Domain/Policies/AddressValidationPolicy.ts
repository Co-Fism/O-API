import { AddressDetails } from '../ValueObjects/AddressDetails.vo.js';
import { AddressLocation } from '../ValueObjects/AddressLocation.vo.js';
import { BuyerIdentity } from '../ValueObjects/BuyerIdentity.vo.js';
import { CountryPostalCode } from '../ValueObjects/CountryPostalCode.vo.js';
import { RecipientIdentity } from '../ValueObjects/RecipientIdentity.vo.js';

/**
 * Extension point for country/market-specific address rules.
 * Implementations belong to Address or an explicitly composed adapter.
 * This contract intentionally has no PCC, NestJS, HTTP, or persistence dependency.
 */
export interface AddressValidationPolicy {
    readonly countryCode: string;
    validate(input: {
        location: AddressLocation;
        details: AddressDetails;
        postalCode?: CountryPostalCode;
        buyer: BuyerIdentity;
        recipient: RecipientIdentity;
    }): void;
}
