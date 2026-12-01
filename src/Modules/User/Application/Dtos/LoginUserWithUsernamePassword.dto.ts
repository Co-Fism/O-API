import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, IsUUID } from 'class-validator';

export class LoginWithUsernamePasswordDto {
    @ApiProperty({ description: 'Login with Username', example: 'ali_ahmadi' })
    @IsString()
    @IsNotEmpty()
    username!: string;
    @ApiProperty({ description: 'Password', example: 'MyP@ssw0rd' })
    @IsString()
    @IsNotEmpty()
    password!: string;

    @ApiProperty({ description: 'One-time challenge returned after OTP verification', required: false })
    @IsOptional()
    @IsUUID()
    challengeId?: string;
}