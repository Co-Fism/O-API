import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateMasterProductTagDto {
    @IsString() @MaxLength(80)
    name!: string;

    @IsOptional() @IsString() @MaxLength(96) @Matches(/^[\\p{L}\\p{N}]+(?:-[\\p{L}\\p{N}]+)*$/u)
    slug?: string;

    @IsOptional() @IsString() @MaxLength(500)
    description?: string;

    @IsOptional() @IsString() @MaxLength(32) @Matches(/^#[0-9a-fA-F]{6}$/)
    color?: string | null;

    @IsOptional() @IsString() @MaxLength(64)
    group?: string;
}
