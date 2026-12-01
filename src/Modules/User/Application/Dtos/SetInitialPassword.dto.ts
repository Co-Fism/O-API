import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export class SetInitialPasswordDto {
    @ApiProperty({ description: 'Request ID returned by POST /users/me/password/otp.', example: '550e8400-e29b-41d4-a716-446655440000' })
    @IsUUID()
    requestId!: string;

    @ApiProperty({ description: 'Six-digit code returned to the verified contact method.', example: '123456' })
    @IsString()
    @Matches(/^\d{6}$/)
    code!: string;

    @ApiProperty({ description: 'New password', minLength: 8, maxLength: 64 })
    @IsString()
    @IsNotEmpty()
    @MinLength(8)
    @MaxLength(64)
    newPassword!: string;
}
