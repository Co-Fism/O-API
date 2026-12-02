import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateMasterProductTagDto {
    @IsString() @MaxLength(80)
    name!: string;

    @IsOptional() @IsString() @MaxLength(96) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    slug?: string;

    @IsOptional() @IsString() @MaxLength(500)
    description?: string;

    @IsOptional() @IsString() @MaxLength(32) @Matches(/^#[0-9a-fA-F]{6}$/)
    color?: string | null;

    @IsOptional() @IsString() @MaxLength(64)
    group?: string;
}
