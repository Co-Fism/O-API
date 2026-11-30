import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { UserStatus } from '../../Domain/Enums/Status.enum.js';

export class ChangeUserStatusDto {
    @IsIn([UserStatus.PENDING, UserStatus.ACTIVE, UserStatus.BLOCKED, UserStatus.SUSPENDED, UserStatus.INACTIVE])
    status!: UserStatus;

    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string;
}
