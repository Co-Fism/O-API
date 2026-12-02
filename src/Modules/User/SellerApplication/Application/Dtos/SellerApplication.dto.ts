import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsEmail, IsIn, IsObject, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class SaveSellerApplicationDto {
  @ApiPropertyOptional({ type: Object, description: 'Partial applicant/storefront profile. Drafts may be saved incrementally.' })
  @IsOptional() @IsObject() profile?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [String], description: 'Opaque private-storage document references; never send Base64 or public URLs.' })
  @IsOptional() @IsArray() @IsString({ each: true }) documentRefs?: string[];
}

export class RequestSellerContactOtpDto {
  @ApiPropertyOptional({ enum: ['EMAIL', 'SMS'], description: 'Optional override. Default is configured priority (email first, SMS fallback).' })
  @IsOptional() @IsIn(['EMAIL', 'SMS']) channel?: 'EMAIL' | 'SMS';
}

export class VerifySellerContactDto {
  @ApiProperty() @IsUUID() requestId!: string;
  @ApiProperty() @IsString() @MinLength(6) @MaxLength(6) code!: string;
}

export class SellerApplicationDecisionDto {
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) reason?: string;
}

export class SellerApplicationMessageDto {
  @ApiProperty({ maxLength: 4000 }) @IsString() @MinLength(1) @MaxLength(4000) body!: string;
}

export class CompleteSellerActivationDto {
  @ApiProperty({ minLength: 5, maxLength: 30 }) @IsString() @MinLength(5) @MaxLength(30) username!: string;
  @ApiProperty({ minLength: 8, maxLength: 64 }) @IsString() @MinLength(8) @MaxLength(64) password!: string;
  @ApiProperty({ description: 'One-time contact verification request ID' }) @IsUUID() requestId!: string;
  @ApiProperty({ description: 'Six-digit contact verification code' }) @IsString() @MinLength(6) @MaxLength(6) code!: string;
  @ApiPropertyOptional({ description: 'Explicit acceptance of seller terms' }) @IsOptional() @IsIn([true]) acceptedTerms?: boolean;
}
