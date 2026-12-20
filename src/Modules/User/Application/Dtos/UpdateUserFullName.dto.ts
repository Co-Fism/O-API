import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class UpdateUserFullNameDto {
  @ApiProperty({ description: 'The canonical account full name used as the Address sender identity.', example: 'محمد‌رضا احمدی' })
  @IsString()
  @Length(3, 100)
  fullName!: string;
}
