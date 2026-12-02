import { IsEnum, IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { SellerTagSource } from '../../Domain/Enums/SellerTagSource.enum.js';

export class AssignSellerTagDto {
  @ApiProperty({ example: 'platform-recommended', description: 'Stable lowercase tag key' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  key!: string;

  @ApiProperty({ example: 'پیشنهاد سایت', description: 'Human-readable tag label' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  label!: string;
}
