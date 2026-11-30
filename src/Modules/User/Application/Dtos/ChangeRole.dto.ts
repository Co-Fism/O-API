import { IsEnum, IsNotEmpty } from 'class-validator';
import { UserRole } from '../../Domain/Enums/Role.enum.js';
import { ApiProperty } from '@nestjs/swagger';

// Seller/Admin/Developer promotions use the dedicated /promote endpoint.
const AllowedRolesForChange: UserRole[] = [
    UserRole.USER,
    UserRole.CUSTOMER,
    UserRole.SUPPORT,
    UserRole.BOT,
];

class ChangeRoleDto {
    @ApiProperty({
        description: 'New basic role. SELLER/ADMIN promotions must use /promote.',
        example: UserRole.CUSTOMER,
        enum: AllowedRolesForChange,
    })
    @IsNotEmpty()
    @IsEnum(AllowedRolesForChange)
    newRole!: UserRole;
}
export { ChangeRoleDto };
