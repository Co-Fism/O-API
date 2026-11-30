import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { CustomerLevel } from '../../Domain/Enums/CustomerLevel.enum.js';
import { SellerLevel } from '../../Domain/Enums/SellerLevel.enum.js';
import { AdminLevel } from '../../Domain/Enums/AdminLevel.enum.js';
import { DeveloperLevel } from '../../Domain/Enums/DeveloperLevel.enum.js';

export class ChangeUserLevelDto {
    // prop
    @ApiProperty({ enum: CustomerLevel, required: false })
    @IsOptional()
    @IsEnum(CustomerLevel)
    customerLevel?: CustomerLevel;

    // prop
    @ApiProperty({ enum: SellerLevel, required: false })
    @IsOptional()
    @IsEnum(SellerLevel)
    sellerLevel?: SellerLevel;

    // prop
    @ApiProperty({ enum: AdminLevel, required: false })
    @IsOptional()
    @IsEnum(AdminLevel)
    adminLevel?: AdminLevel;

    // Informational role level; it is not editable through this endpoint.
    @ApiProperty({ enum: DeveloperLevel, required: false })
    @IsOptional()
    @IsEnum(DeveloperLevel)
    developerLevel?: DeveloperLevel;
}