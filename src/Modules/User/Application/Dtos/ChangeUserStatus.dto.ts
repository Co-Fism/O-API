import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsString, MinLength, MaxLength } from 'class-validator';
import { UserStatus } from '../../Domain/Enums/Status.enum.js';

export class ChangeUserStatusDto {
    @ApiProperty({ description: 'New account status', enum: UserStatus, example: UserStatus.BLOCKED })
    @IsIn([UserStatus.PENDING, UserStatus.ACTIVE, UserStatus.BLOCKED, UserStatus.SUSPENDED, UserStatus.INACTIVE])
    status!: UserStatus;

    @ApiProperty({ description: 'Required reason for the status change', example: 'Repeated policy violations', minLength: 3, maxLength: 500 })
    @IsString()
    @MinLength(3)
    @MaxLength(500)
    reason?: string;
}
