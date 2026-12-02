import { Transform, Type } from 'class-transformer';
import { IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';

export class MasterProductListQueryDto {
    @IsOptional() @Type(() => Number) @IsInt() @Min(1)
    page = 1;

    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
    limit = 25;

    @IsOptional() @IsString() q?: string;
    @IsOptional() @IsString() categoryId?: string;
    @IsOptional() @IsEnum(MasterProductStatus) status?: MasterProductStatus;
    @IsOptional() @IsString() brand?: string;
    @IsOptional() @IsString() model?: string;
    @IsOptional() @IsString() series?: string;

    @IsOptional()
    @Transform(({ value }) => typeof value === 'string' ? value.split(',').map((item) => item.trim()).filter(Boolean) : value)
    tagIds?: string[];

    @IsOptional() @IsIn(['any', 'all'])
    tagMatch: 'any' | 'all' = 'any';

    @IsOptional() @IsDateString() createdFrom?: string;
    @IsOptional() @IsDateString() createdTo?: string;

    @IsOptional() @IsIn(['createdAt', 'updatedAt', 'title', 'brand', 'status'])
    sortBy: 'createdAt' | 'updatedAt' | 'title' | 'brand' | 'status' = 'createdAt';

    @IsOptional() @IsIn(['asc', 'desc'])
    sortOrder: 'asc' | 'desc' = 'desc';

    @IsOptional()
    @Transform(({ value }) => typeof value === 'string' ? value.split(',').map((item) => item.trim()).filter(Boolean) : value)
    fields?: string[];
}
