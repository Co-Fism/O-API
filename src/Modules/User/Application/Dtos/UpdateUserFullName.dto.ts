import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class UpdateUserFullNameDto {
  @ApiProperty({ description: 'The account holder full name used as the canonical address sender identity.', example: 'Alex Müller' })
  @IsString()
  @Length(3, 100)
  fullName!: string;
}
