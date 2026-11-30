import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches } from "class-validator";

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
    @Matches(/^\\d{6}$/)
    otpCode?: string;
}
export { ChangeEmailDto }