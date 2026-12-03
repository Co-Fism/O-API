import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { SellerStatus } from '../../Domain/Enums/SellerStatus.enum.js';

export class UpdateSellerStatusDto {
  @ApiProperty({ description: 'وضعیت جدید غرفه', enum: SellerStatus, example: SellerStatus.ACTIVE })
  @IsEnum(SellerStatus)
  status!: SellerStatus;
}
