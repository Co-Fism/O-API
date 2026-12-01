import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { UserStatus } from '../../Domain/Enums/Status.enum.js';

export class ChangeUserStatusDto {
    @ApiProperty({ description: 'New account status', enum: UserStatus, example: UserStatus.BLOCKED })
    @IsIn([UserStatus.PENDING, UserStatus.ACTIVE, UserStatus.BLOCKED, UserStatus.SUSPENDED, UserStatus.INACTIVE])
    status!: UserStatus;

    @ApiPropertyOptional({ description: 'Optional reason for the status change', example: 'Repeated policy violations', maxLength: 500 })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string;
}
