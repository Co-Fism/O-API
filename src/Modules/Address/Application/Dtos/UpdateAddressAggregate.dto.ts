import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDefined, IsInt, IsOptional, IsString, Length, Min, ValidateIf, ValidateNested } from 'class-validator';
import { AddressLocationDto } from './AddressLocation.dto.js';
import { AddressDetailsDto } from './AddressDetails.dto.js';
import { AddressRecipientDto } from './AddressRecipient.dto.js';

export class UpdateAddressAggregateDto {
  @ApiProperty({ description: 'Current aggregate version; stale writes are rejected with HTTP 409.' })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({ maxLength: 80 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 80)
  label?: string;

  @ApiPropertyOptional({ type: AddressLocationDto })
  @ValidateIf((_object, value) => value !== undefined)
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressLocationDto)
  location?: AddressLocationDto;

  @ApiPropertyOptional({ type: AddressDetailsDto })
  @ValidateIf((_object, value) => value !== undefined)
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressDetailsDto)
  details?: AddressDetailsDto;

  @ApiPropertyOptional({ description: 'Send null to remove an existing postal code.', maxLength: 32, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 32)
  postalCode?: string | null;

  @ApiPropertyOptional({
    description: 'Overrides the sender name snapshot for this address only; it never changes the authenticated User account full name.',
    minLength: 3,
    maxLength: 100,
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(3, 100)
  senderFullName?: string;

  @ApiPropertyOptional({ type: AddressRecipientDto })
  @ValidateIf((_object, value) => value !== undefined)
  @IsDefined()
  @ValidateNested()
  @Type(() => AddressRecipientDto)
  recipient?: AddressRecipientDto;
}
