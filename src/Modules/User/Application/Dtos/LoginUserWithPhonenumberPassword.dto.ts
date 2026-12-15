import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID, Matches } from 'class-validator';

class LoginWithPhonePasswordDto {
    @ApiProperty({ description: 'Login with phone number in Iranian national or international E.164 format', example: '+989123456789' })
    @IsString()
    @IsNotEmpty()
    @Matches(/^(?:\+[1-9][0-9]{7,14}|(?:\+98|0098|98|0)?9[0-9]{9})$/, { message: 'Invalid supported Iranian or E.164 phone number' })
    phoneNumber!: string;

    @ApiProperty({ description: 'Password', example: 'MyP@ssw0rd' })
    @IsString()
    @IsNotEmpty()
    password!: string;

    @ApiProperty({ description: 'One-time challenge returned after OTP verification. Required by accounts that have a password.', example: '550e8400-e29b-41d4-a716-446655440000', required: false })
    @IsOptional()
    @IsUUID()
    challengeId?: string;
}

export { LoginWithPhonePasswordDto };
