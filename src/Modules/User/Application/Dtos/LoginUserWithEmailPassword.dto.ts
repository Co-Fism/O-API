import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsOptional, IsString, IsUUID } from 'class-validator';
class LoginWithEmailPassword {
    @ApiProperty({ description: 'Login with email', example: 'ali@test.com' }) 
    @IsEmail()
    @IsNotEmpty()
    email!: string;
    @ApiProperty({ description: 'Password', example: 'MyP@ssw0rd' }) 
    @IsString()
    @IsNotEmpty()
    password!: string;

    @ApiProperty({ description: 'One-time challenge returned after OTP verification. Required by accounts that have a password.', example: '550e8400-e29b-41d4-a716-446655440000', required: false })
    @IsOptional()
    @IsUUID()
    challengeId?: string;
}
export{LoginWithEmailPassword}