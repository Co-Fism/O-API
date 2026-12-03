import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsDateString, IsEnum, IsIn, IsInt,
  IsNumber, IsOptional, IsString, Max, MaxLength, Min,
} from 'class-validator';
import { SellerStatus, SellerVerificationStatus } from '../../Domain/Enums/SellerStatus.enum.js';

export class SellerListQueryDto {
  @ApiPropertyOptional({ description: 'شماره صفحه؛ اختیاری، پیش‌فرض ۱', example: 1, minimum: 1, default: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page = 1;

  @ApiPropertyOptional({ description: 'تعداد نتایج هر صفحه؛ اختیاری، پیش‌فرض ۲۵ و حداکثر ۱۰۰', example: 25, minimum: 1, maximum: 100, default: 25 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit = 25;

  @ApiPropertyOptional({ description: 'جست‌وجو در نام، شناسه نمایشی (slug) و توضیحات غرفه', example: 'mobile', maxLength: 256 })
  @IsOptional() @IsString() @MaxLength(256)
  q?: string;

  @ApiPropertyOptional({ description: 'فیلتر وضعیت غرفه', enum: SellerStatus })
  @IsOptional() @IsEnum(SellerStatus)
  status?: SellerStatus;

  @ApiPropertyOptional({ description: 'فیلتر وضعیت تأیید غرفه', enum: SellerVerificationStatus })
  @IsOptional() @IsEnum(SellerVerificationStatus)
  verificationStatus?: SellerVerificationStatus;

  @ApiPropertyOptional({ description: 'حداقل امتیاز غرفه (شامل مقدار مرزی)', example: 4, minimum: 0, maximum: 5 })
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(5)
  minRating?: number;

  @ApiPropertyOptional({ description: 'حداکثر امتیاز غرفه (شامل مقدار مرزی)', example: 5, minimum: 0, maximum: 5 })
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(5)
  maxRating?: number;

  @ApiPropertyOptional({ description: 'حداقل تعداد محصولات تأییدشده غرفه', example: 10, minimum: 0 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  minProducts?: number;

  @ApiPropertyOptional({ description: 'حداکثر تعداد محصولات تأییدشده غرفه', example: 100, minimum: 0 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  maxProducts?: number;

  @ApiPropertyOptional({ description: 'حداقل تعداد سفارش‌های تکمیل‌شده', example: 20, minimum: 0 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  minCompletedOrders?: number;

  @ApiPropertyOptional({ description: 'حداکثر تعداد سفارش‌های تکمیل‌شده', example: 500, minimum: 0 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  maxCompletedOrders?: number;

  @ApiPropertyOptional({ description: 'فیلتر براساس کلید تگ‌ها؛ چند مقدار را با کاما جدا کنید', type: [String], example: 'platform-recommended,verified-store' })
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true })
  @Transform(({ value }) => typeof value === 'string'
    ? value.split(',').map((item) => item.trim()).filter(Boolean)
    : value)
  tags?: string[];

  @ApiPropertyOptional({ description: 'فیلتر تاریخ ایجاد از (ISO 8601)', example: '2026-01-01T00:00:00.000Z', format: 'date-time' })
  @IsOptional() @IsDateString()
  createdFrom?: string;

  @ApiPropertyOptional({ description: 'فیلتر تاریخ ایجاد تا (ISO 8601)', example: '2026-12-31T23:59:59.000Z', format: 'date-time' })
  @IsOptional() @IsDateString()
  createdTo?: string;

  @ApiPropertyOptional({
    description: 'فیلد مرتب‌سازی نتایج',
    enum: ['createdAt', 'updatedAt', 'name', 'rating', 'productsCount', 'activity'],
    default: 'createdAt',
  })
  @IsOptional() @IsIn(['createdAt', 'updatedAt', 'name', 'rating', 'productsCount', 'activity'])
  sortBy: 'createdAt' | 'updatedAt' | 'name' | 'rating' | 'productsCount' | 'activity' = 'createdAt';

  @ApiPropertyOptional({ description: 'جهت مرتب‌سازی', enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional() @IsIn(['asc', 'desc'])
  sortOrder: 'asc' | 'desc' = 'desc';

  @ApiPropertyOptional({ description: 'فیلدهای خروجی؛ چند فیلد را با کاما جدا کنید. فیلد id همیشه حفظ می‌شود', type: [String], example: 'id,name,rating,tags' })
  @IsOptional() @IsArray() @ArrayMaxSize(16) @IsString({ each: true })
  @Transform(({ value }) => typeof value === 'string'
    ? value.split(',').map((item) => item.trim()).filter(Boolean)
    : value)
  fields?: string[];
}
