import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { SellerVerificationStatus } from '../../Domain/Enums/SellerStatus.enum.js';

export class UpdateSellerVerificationDto {
  @ApiProperty({ description: 'وضعیت احراز هویت/تأیید غرفه', enum: SellerVerificationStatus, example: SellerVerificationStatus.VERIFIED })
  @IsEnum(SellerVerificationStatus)
  status!: SellerVerificationStatus;
}
