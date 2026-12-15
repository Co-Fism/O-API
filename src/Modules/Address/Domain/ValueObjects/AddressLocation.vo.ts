import { InvalidAddressValueException } from '../Exceptions/InvalidAddressValue.exception.js';
import { CountryCode } from './CountryCode.vo.js';

export interface GeographicArea {
    /** Stable identifier supplied by a geography catalog; never inferred from its display label. */
    readonly id?: string;
    readonly name: string;
}

/** Country-neutral administrative geography. District/region are optional and populated by country adapters. */
export class AddressLocation {
    private constructor(
        private readonly countryCode: CountryCode,
        private readonly province?: GeographicArea,
        private readonly city?: GeographicArea,
        private readonly district?: GeographicArea,
        private readonly region?: GeographicArea,
    ) {}

    static create(props: {
        countryCode: string;
        province?: GeographicArea;
        city?: GeographicArea;
        district?: GeographicArea;
        region?: GeographicArea;
    }): AddressLocation {
        const validateArea = (field: string, area: GeographicArea | undefined, required: boolean): void => {
            if (!area && !required) return;
            const name = area?.name?.normalize('NFC').trim();
            if (!name || name.length > 120 || /[\u0000-\u001F\u007F]/u.test(name)) {
                throw new InvalidAddressValueException(field, 'name must contain 1-120 printable characters');
            }
            if (area?.id !== undefined && (!area.id.trim() || area.id.length > 128)) {
                throw new InvalidAddressValueException(`${field}.id`, 'must contain 1-128 characters');
            }
        };

        validateArea('province', props.province, false);
        validateArea('city', props.city, false);
        validateArea('district', props.district, false);
        validateArea('region', props.region, false);

        return new AddressLocation(
            CountryCode.create(props.countryCode),
            props.province ? { ...props.province, name: props.province.name.normalize('NFC').trim() } : undefined,
            props.city ? { ...props.city, name: props.city.name.normalize('NFC').trim() } : undefined,
            props.district ? { ...props.district, name: props.district.name.normalize('NFC').trim() } : undefined,
            props.region ? { ...props.region, name: props.region.name.normalize('NFC').trim() } : undefined,
        );
    }

    getCountryCode(): string { return this.countryCode.getValue(); }
    getProvince(): GeographicArea | undefined { return this.province ? { ...this.province } : undefined; }
    getCity(): GeographicArea | undefined { return this.city ? { ...this.city } : undefined; }
    getDistrict(): GeographicArea | undefined { return this.district ? { ...this.district } : undefined; }
    getRegion(): GeographicArea | undefined { return this.region ? { ...this.region } : undefined; }
}
