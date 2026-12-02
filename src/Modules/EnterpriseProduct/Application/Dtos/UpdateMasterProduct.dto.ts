import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDateString, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { MasterProductIdentifierDto } from './MasterProductIdentifier.dto.js';

export class UpdateMasterProductDto {
    @IsOptional() @IsString() @MaxLength(200)
    title?: string;

    @IsOptional() @IsString() @MaxLength(10000)
    description?: string;

    @IsOptional() @IsString() @MaxLength(128)
    categoryId?: string;

    @IsOptional() @IsString() @MaxLength(120)
    brand?: string | null;

    @IsOptional() @IsString() @MaxLength(120)
    model?: string | null;

    @IsOptional() @IsString() @MaxLength(120)
    series?: string | null;

    @IsOptional() @IsString() @MaxLength(120)
    manufacturerPartNumber?: string | null;

    @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => MasterProductIdentifierDto)
    identifiers?: MasterProductIdentifierDto[];

    @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true })
    tagIds?: string[];

    @IsOptional() @IsDateString()
    expiresAt?: string | null;
}
