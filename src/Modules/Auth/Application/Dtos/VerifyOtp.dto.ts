import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class VerifyOtpDto {
    // prop
    @ApiProperty({ description: 'Phone or Email', example: '09123456789' })
    @IsString()
    @IsNotEmpty()
    @MaxLength(254)
    identifier!: string;

    @ApiProperty({ description: 'Request ID returned by POST /auth/otp/request. It binds verification to that specific OTP request.', example: '550e8400-e29b-41d4-a716-446655440000' })
    @IsUUID()
    requestId!: string;

    // prop
    @ApiProperty({ description: 'Six-digit OTP delivered to the supplied identifier.', example: '123456' })
    @IsString()
    @IsNotEmpty()
    @Matches(/^\d{6}$/, { message: 'OTP code must contain exactly 6 digits.' })
    code!: string;
}