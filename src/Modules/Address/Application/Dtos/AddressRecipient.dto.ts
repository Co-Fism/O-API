import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsString, Length, ValidateIf } from 'class-validator';

export class AddressRecipientDto {
  @ApiProperty({ description: 'When true, recipient snapshot is copied from the canonical buyer identity.' })
  @IsBoolean()
  sameAsBuyer!: boolean;

  @ApiPropertyOptional({ maxLength: 120 })
  @ValidateIf((_value, value) => value !== undefined)
  @IsString()
  @Length(1, 120)
  fullName?: string;

  @ApiPropertyOptional({ description: 'E.164 recipient phone when recipient differs from buyer.' })
  @ValidateIf((_value, value) => value !== undefined)
  @IsString()
  @Length(7, 20)
  phone?: string;
}
