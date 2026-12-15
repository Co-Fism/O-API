import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDefined, IsOptional, IsString, Length, Matches, ValidateNested } from 'class-validator';
import { AddressAreaDto } from './AddressArea.dto.js';

export class AddressLocationDto {
  @ApiProperty({ example: 'DE', minLength: 2, maxLength: 2 })
  @IsString()
  @Length(2, 2)
  @Matches(/^[A-Z]{2}$/)
  countryCode!: string;

  @ApiProperty({ type: AddressAreaDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressAreaDto)
  province!: AddressAreaDto;

  @ApiProperty({ type: AddressAreaDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressAreaDto)
  city!: AddressAreaDto;

  @ApiPropertyOptional({ type: AddressAreaDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AddressAreaDto)
  district?: AddressAreaDto;

  @ApiPropertyOptional({ type: AddressAreaDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AddressAreaDto)
  region?: AddressAreaDto;
}
