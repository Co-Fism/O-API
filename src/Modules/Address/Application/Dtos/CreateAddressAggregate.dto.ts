import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsString, Length, ValidateIf, ValidateNested } from 'class-validator';
import { AddressLocationDto } from './AddressLocation.dto.js';
import { AddressDetailsDto } from './AddressDetails.dto.js';
import { AddressRecipientDto } from './AddressRecipient.dto.js';

export class CreateAddressAggregateDto {
  @ApiProperty({ example: 'Home', maxLength: 80 })
  @IsString()
  @Length(1, 80)
  label!: string;

  @ApiProperty({ type: AddressLocationDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressLocationDto)
  location!: AddressLocationDto;

  @ApiProperty({ type: AddressDetailsDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressDetailsDto)
  details!: AddressDetailsDto;

  @ApiPropertyOptional({ example: '20095', maxLength: 128 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 128)
  postalCode?: string;

  @ApiPropertyOptional({ description: 'Optional address-scoped sender name. For accounts with a real name this overrides only this address snapshot; for placeholder accounts it completes the User profile only when ADDRESS_SENDER_PROFILE_COMPLETION_ENABLED=true.' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(3, 100)
  senderFullName?: string;

  @ApiProperty({ type: AddressRecipientDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressRecipientDto)
  recipient!: AddressRecipientDto;

  @ApiPropertyOptional({ default: false })
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isDefault?: boolean;
}
