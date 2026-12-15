import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';

/** Structured delivery instructions and physical components, independent of country-specific field labels. */
export class AddressDetails {
    private constructor(
        private readonly addressLine: string,
        private readonly street?: string,
        private readonly alley?: string,
        private readonly plaque?: string,
        private readonly unit?: string,
        private readonly buildingName?: string,
        private readonly deliveryInstructions?: string,
    ) {}

    static create(props: {
        addressLine: string;
        street?: string;
        alley?: string;
        plaque?: string;
        unit?: string;
        buildingName?: string;
        deliveryInstructions?: string;
    }): AddressDetails {
        const normalize = (field: string, value: string | undefined, required = false): string | undefined => {
            if (value === undefined) {
                if (required) throw new InvalidAddressValueException(field, 'is required');
                return undefined;
            }
            const result = value.normalize('NFC').trim().replace(/\\s+/gu, ' ');
            if ((!result && required) || result.length > 500 || /[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]/u.test(result)) {
                throw new InvalidAddressValueException(field, required ? 'is required and must be at most 500 characters' : 'must be at most 500 printable characters');
            }
            return result || undefined;
        };

        return new AddressDetails(
            normalize('addressLine', props.addressLine, true)!,
            normalize('street', props.street),
            normalize('alley', props.alley),
            normalize('plaque', props.plaque),
            normalize('unit', props.unit),
            normalize('buildingName', props.buildingName),
            normalize('deliveryInstructions', props.deliveryInstructions),
        );
    }

    getAddressLine(): string { return this.addressLine; }
    getStreet(): string | undefined { return this.street; }
    getAlley(): string | undefined { return this.alley; }
    getPlaque(): string | undefined { return this.plaque; }
    getUnit(): string | undefined { return this.unit; }
    getBuildingName(): string | undefined { return this.buildingName; }
    getDeliveryInstructions(): string | undefined { return this.deliveryInstructions; }
}
