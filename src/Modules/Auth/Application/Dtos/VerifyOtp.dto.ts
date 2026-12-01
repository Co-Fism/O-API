import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class VerifyOtpDto {
    // prop
    @ApiProperty({ description: 'Phone or Email', example: '09123456789' })
    @IsString()
    @IsNotEmpty()
    @MaxLength(254)
    identifier!: string;

    @ApiProperty({ description: 'Request ID returned by the OTP request endpoint' })
    @IsUUID()
    requestId!: string;

    // prop
    @ApiProperty({ description: 'OTP Code', example: '123456' })
    @IsString()
    @IsNotEmpty()
    @Matches(/^\d{6}$/, { message: 'OTP code must contain exactly 6 digits.' })
    code!: string;
}