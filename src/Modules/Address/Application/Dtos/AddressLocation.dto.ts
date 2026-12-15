import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDefined, IsString, Length, Matches, ValidateIf, ValidateNested } from 'class-validator';
import { AddressAreaDto } from './AddressArea.dto.js';

export class AddressLocationDto {
  @ApiPropertyOptional({ example: 'IR', default: 'IR', minLength: 2, maxLength: 2 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsDefined()
  @IsString()
  @Length(2, 2)
  @Matches(/^[A-Za-z]{2}$/)
  countryCode?: string;

  @ApiPropertyOptional({ type: AddressAreaDto })
  @ValidateIf((_object, value) => value !== undefined)
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressAreaDto)
  province?: AddressAreaDto;

  @ApiPropertyOptional({ type: AddressAreaDto })
  @ValidateIf((_object, value) => value !== undefined)
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressAreaDto)
  city?: AddressAreaDto;

  @ApiPropertyOptional({ type: AddressAreaDto })
  @ValidateIf((_object, value) => value !== undefined)
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressAreaDto)
  district?: AddressAreaDto;

  @ApiPropertyOptional({ type: AddressAreaDto })
  @ValidateIf((_object, value) => value !== undefined)
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressAreaDto)
  region?: AddressAreaDto;
}
