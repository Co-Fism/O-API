export class InvalidAddressValueException extends Error {
    constructor(field: string, reason: string) {
        super(`Invalid address value for ${field}: ${reason}`);
        this.name = 'InvalidAddressValueException';
    }
}
