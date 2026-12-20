import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Length, ValidateIf } from 'class-validator';

export class AddressAreaDto {
  @ApiPropertyOptional({ maxLength: 128 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 128)
  id?: string;

  @ApiProperty({ maxLength: 256 })
  @IsString()
  @Length(1, 256)
  name!: string;
}
