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

    @ApiPropertyOptional({ description: 'Six-digit phone OTP (required for passwordless accounts)', example: '123456' })
    @IsOptional()
    @IsString()
    @Matches(/^\d{6}$/)
    otpCode?: string;

    @ApiProperty({ description: 'Request ID returned by /users/me/email/verification/otp' })
    @IsUUID()
    emailVerificationRequestId!: string;

    @ApiProperty({ description: 'Six-digit code sent to the new email address' })
    @IsString()
    @Matches(/^\d{6}$/)
    emailVerificationCode!: string;
}
export { ChangeEmailDto }