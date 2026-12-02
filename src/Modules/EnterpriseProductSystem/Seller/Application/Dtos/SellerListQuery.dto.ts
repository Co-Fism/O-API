import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsDateString, IsEnum, IsIn, IsInt,
  IsNumber, IsOptional, IsString, Max, MaxLength, Min,
} from 'class-validator';
import { SellerStatus, SellerVerificationStatus } from '../../Domain/Enums/SellerStatus.enum.js';

export class SellerListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit = 25;

  @IsOptional() @IsString() @MaxLength(256)
  q?: string;

  @IsOptional() @IsEnum(SellerStatus)
  status?: SellerStatus;

  @IsOptional() @IsEnum(SellerVerificationStatus)
  verificationStatus?: SellerVerificationStatus;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(5)
  minRating?: number;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(5)
  maxRating?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  minProducts?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  maxProducts?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  minCompletedOrders?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  maxCompletedOrders?: number;

  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true })
  @Transform(({ value }) => typeof value === 'string'
    ? value.split(',').map((item) => item.trim()).filter(Boolean)
    : value)
  tags?: string[];

  @IsOptional() @IsDateString()
  createdFrom?: string;

  @IsOptional() @IsDateString()
  createdTo?: string;

  @IsOptional() @IsIn(['createdAt', 'updatedAt', 'name', 'rating', 'productsCount', 'activity'])
  sortBy: 'createdAt' | 'updatedAt' | 'name' | 'rating' | 'productsCount' | 'activity' = 'createdAt';

  @IsOptional() @IsIn(['asc', 'desc'])
  sortOrder: 'asc' | 'desc' = 'desc';

  @IsOptional() @IsArray() @ArrayMaxSize(16) @IsString({ each: true })
  @Transform(({ value }) => typeof value === 'string'
    ? value.split(',').map((item) => item.trim()).filter(Boolean)
    : value)
  fields?: string[];
}
