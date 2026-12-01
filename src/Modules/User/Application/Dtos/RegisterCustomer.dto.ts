import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MinLength, MaxLength } from 'class-validator';

export class RegisterCustomerDto {
    // prop
    @ApiProperty({ 
        description: 'Full name', 
        example: 'Ali Ahmadi', 
        minLength: 3, 
        maxLength: 60 
    })
    @IsString()
    @IsNotEmpty()
    @MinLength(3)
    @MaxLength(60)
    fullName!: string;

    // prop
    @ApiProperty({ 
        description: 'Email address (optional)', 
        example: 'ali@test.com', 
        required: false,
        nullable: true
    })
    @IsEmail()
    @IsOptional()
    email?: string | null;

    @ApiPropertyOptional({ description: 'Request ID returned by /users/me/email/verification/otp' })
    @IsOptional()
    @IsUUID()
    emailVerificationRequestId?: string;

    @ApiPropertyOptional({ description: 'Six-digit code sent to the email being attached' })
    @IsOptional()
    @Matches(/^\d{6}$/)
    emailVerificationCode?: string;
}