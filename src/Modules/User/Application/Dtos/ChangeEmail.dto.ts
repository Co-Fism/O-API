import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsEmail, IsNotEmpty, IsOptional, IsString, IsUUID, Matches } from "class-validator";

class ChangeEmailDto {
    @ApiProperty({ description: 'New email address', example: 'new_ali@test.com' })
    @IsEmail()
    @IsNotEmpty()
    newEmail!: string;

    @ApiPropertyOptional({ description: 'Current password (required for password-protected accounts)' })
    @IsOptional()
    @IsString()
    password?: string;

    @ApiProperty({ description: 'Request ID returned by POST /users/me/email/verification/otp.', example: '550e8400-e29b-41d4-a716-446655440000' })
    @IsUUID()
    emailVerificationRequestId!: string;

    @ApiProperty({ description: 'Six-digit code sent to the new email address.', example: '123456' })
    @IsString()
    @Matches(/^\d{6}$/)
    emailVerificationCode!: string;
}
export { ChangeEmailDto }