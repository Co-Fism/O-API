import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail, IsObject, IsOptional, IsString, IsUrl, MaxLength, MinLength,
} from 'class-validator';

export class CreateSellerDto {
  @ApiProperty({ description: 'نام عمومی غرفه', example: 'فروشگاه نمونه', maxLength: 120 })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ description: 'شناسه نمایشی یکتای غرفه؛ در صورت عدم ارسال از نام ساخته می‌شود (برای نام فارسی بهتر است صریحاً ارسال شود)', example: 'sample-store', maxLength: 120 })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  slug?: string;

  @ApiPropertyOptional({ description: 'توضیحات عمومی غرفه', example: 'عرضه‌کننده محصولات دیجیتال', maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiPropertyOptional({ description: 'آدرس تصویر لوگوی غرفه', example: 'https://cdn.example.com/logo.png', nullable: true })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  logoUrl?: string | null;

  @ApiPropertyOptional({ description: 'آدرس تصویر کاور غرفه', example: 'https://cdn.example.com/cover.png', nullable: true })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  coverUrl?: string | null;

  @ApiPropertyOptional({ description: 'وب‌سایت عمومی غرفه', example: 'https://example.com', nullable: true })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  websiteUrl?: string | null;

  @ApiPropertyOptional({ description: 'ایمیل پشتیبانی عمومی غرفه', example: 'support@example.com', nullable: true })
  @IsOptional()
  @IsEmail()
  supportEmail?: string | null;

  @ApiPropertyOptional({ description: 'شماره تماس پشتیبانی عمومی غرفه', example: '+982100000000', nullable: true, maxLength: 32 })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  supportPhone?: string | null;

  @ApiPropertyOptional({ description: 'نشانی عمومی غرفه به‌صورت شیء ساختاریافته', type: 'object', properties: { country: { type: 'string', example: 'IR' }, city: { type: 'string', example: 'Tehran' }, addressLine: { type: 'string', example: 'خیابان نمونه' } }, additionalProperties: false, example: { country: 'IR', city: 'Tehran', addressLine: 'خیابان نمونه' } })
  @IsOptional()
  @IsObject()
  address?: Record<string, unknown>;
}
