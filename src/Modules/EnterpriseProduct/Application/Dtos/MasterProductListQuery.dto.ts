import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, IsArray, Max, Min, MaxLength } from 'class-validator';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';

export class MasterProductListQueryDto {
    @IsOptional() @Type(() => Number) @IsInt() @Min(1)
    page = 1;

    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
    limit = 25;

    @IsOptional() @IsString() @MaxLength(256) q?: string;
    @IsOptional() @IsString() categoryId?: string;
    @IsOptional() @IsEnum(MasterProductStatus) status?: MasterProductStatus;
    @IsOptional() @IsString() brand?: string;
    @IsOptional() @IsString() model?: string;
    @IsOptional() @IsString() series?: string;

    @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true })
    @Transform(({ value }) => typeof value === 'string' ? value.split(',').map((item) => item.trim()).filter(Boolean) : value)
    tagIds?: string[];

    @IsOptional() @IsIn(['any', 'all'])
    tagMatch: 'any' | 'all' = 'any';

    @IsOptional() @IsDateString() createdFrom?: string;
    @IsOptional() @IsDateString() createdTo?: string;

    @IsOptional() @IsIn(['createdAt', 'updatedAt', 'title', 'brand', 'status', 'relevance'])
    sortBy: 'createdAt' | 'updatedAt' | 'title' | 'brand' | 'status' | 'relevance' = 'createdAt';

    @IsOptional() @IsIn(['asc', 'desc'])
    sortOrder: 'asc' | 'desc' = 'desc';

    @IsOptional() @IsArray() @ArrayMaxSize(16) @IsString({ each: true })
    @Transform(({ value }) => typeof value === 'string' ? value.split(',').map((item) => item.trim()).filter(Boolean) : value)
    fields?: string[];
}
