import { IsIn, IsNotEmpty } from 'class-validator';
import { UserRole } from '../../Domain/Enums/Role.enum.js';
import { ApiProperty } from '@nestjs/swagger';

// CUSTOMER -> privileged role promotions use /promote. USER and DEVELOPER
// are intentionally excluded: USER registration and DEVELOPER management
// have dedicated security rules.
const AllowedRolesForChange: UserRole[] = [
    UserRole.CUSTOMER,
    UserRole.SELLER,
    UserRole.ADMIN,
    UserRole.SUPPORT,
    UserRole.BOT,
];

class ChangeRoleDto {
    @ApiProperty({
        description: 'New role. CUSTOMER promotions to SELLER/ADMIN/SUPPORT must use /promote.',
        example: UserRole.CUSTOMER,
        enum: AllowedRolesForChange,
    })
    @IsNotEmpty()
    @IsIn(AllowedRolesForChange, { message: `newRole must be one of: ${AllowedRolesForChange.join(', ')}.` })
    newRole!: UserRole;
}
export { ChangeRoleDto };
