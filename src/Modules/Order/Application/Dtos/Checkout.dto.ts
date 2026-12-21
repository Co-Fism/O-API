import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';

class CheckoutDto {
    @ApiProperty({ description: 'canonical AddressId selected for checkout (24 hexadecimal characters)', example: '65b2f6d2a3c4d5e6f7a8b901' })
    @Matches(/^[0-9a-f]{24}$/i, { message: 'Invalid Address ID' })
    @IsNotEmpty()
    addressId!: string;

    /** Deprecated display-only input retained temporarily for existing clients; checkout always uses the persisted aggregate snapshot. */
    @ApiProperty({ required: false, deprecated: true, description: 'Ignored. The shipping snapshot is always built from the owned Address aggregate.' })
    @IsOptional()
    @IsString()
    shippingAddress?: string;
}
export { CheckoutDto }