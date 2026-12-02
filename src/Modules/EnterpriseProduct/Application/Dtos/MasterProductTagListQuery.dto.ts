import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Max, Min, MaxLength } from 'class-validator';

export class MasterProductTagListQueryDto {
    @IsOptional() @Type(() => Number) @IsInt() @Min(1)
    page = 1;

    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
    limit = 50;

    @IsOptional() @IsString() @MaxLength(256)
    q?: string;

    @IsOptional() @IsString()
    group?: string;

    @IsOptional()
    @Transform(({ value }) => value === true || value === 'true')
    @IsBoolean()
    isActive?: boolean;
}
