import { IsEnum } from 'class-validator';
import { MasterProductStatus } from '../../Domain/Enums/MasterProductStatus.enum.js';

export class ChangeMasterProductStatusDto {
    @IsEnum(MasterProductStatus)
    status!: MasterProductStatus;
}
