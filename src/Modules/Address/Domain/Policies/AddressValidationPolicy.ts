import { AddressDetails } from '../ValueObjects/AddressDetails.vo.js';
import { AddressLocation } from '../ValueObjects/AddressLocation.vo.js';
import { BuyerIdentity } from '../ValueObjects/BuyerIdentity.vo.js';
import { CountryPostalCode } from '../ValueObjects/CountryPostalCode.vo.js';
import { RecipientIdentity } from '../ValueObjects/RecipientIdentity.vo.js';

/**
 * Country-specific address rules. Implementations stay inside the Address boundary;
 * PCC may administer serializable policy configuration through an outer adapter.
 */
export interface AddressValidationPolicy {
  readonly countryCode: string;
  readonly policyVersion: number;
  normalizePhone(value: string): string;
  normalizePostalCode?(value: string): string;
  normalizeText?(value: string): string;
  normalizeField?(field: string, value: string): string;
  validateField?(field: string, value: string | undefined): void;
  validateLocation?(location: AddressLocation): void;
  validate(input: {
    location: AddressLocation;
    details: AddressDetails;
    postalCode?: CountryPostalCode;
    buyer: BuyerIdentity;
    recipient: RecipientIdentity;
    label?: string;
  }): void;
}
