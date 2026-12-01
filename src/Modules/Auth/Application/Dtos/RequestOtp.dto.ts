import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class RequestOtpDto {
    // prop
    @ApiProperty({ description: 'Account email address or phone number used to receive the login code.', example: 'user@example.com' })
    @IsString()
    @IsNotEmpty()
    @MaxLength(254)
    identifier!: string;
}