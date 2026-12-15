import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID } from 'class-validator';

class CheckoutDto {
    @ApiProperty({ description: 'Address aggregate UUID selected for checkout', example: '4f8d7a2c-8a12-4f3d-9b72-6c8a9f3e2d10' })
    @IsUUID('4', { message: 'Invalid Address aggregate ID' })
    @IsNotEmpty()
    addressId!: string;

    /** Deprecated display-only input retained temporarily for existing clients; checkout always uses the persisted aggregate snapshot. */
    @ApiProperty({ required: false, deprecated: true, description: 'Ignored. The shipping snapshot is always built from the owned Address aggregate.' })
    @IsOptional()
    @IsString()
    shippingAddress?: string;
}
export { CheckoutDto }