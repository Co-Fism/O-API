import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { MasterProductIdentifierType } from '../../Domain/Enums/MasterProductIdentifierType.enum.js';

export class MasterProductIdentifierDto {
    @IsEnum(MasterProductIdentifierType)
    type!: MasterProductIdentifierType;

    @IsString()
    @MaxLength(128)
    value!: string;

    @IsOptional()
    @IsString()
    @MaxLength(120)
    issuer?: string | null;
}
