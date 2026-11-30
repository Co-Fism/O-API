import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { UserRole } from '../../Domain/Enums/Role.enum.js';

const AllowedRolesForPromote: UserRole[] = [
  UserRole.SELLER,
  UserRole.ADMIN,
  UserRole.SUPPORT,
];
export class PromoteUserDto {
    // prop
    @ApiProperty({ 
        description: 'New role for user', 
        enum: AllowedRolesForPromote, 
        example: UserRole.SELLER 
    })
    @IsIn(AllowedRolesForPromote, { message: `newRole must be one of: ${AllowedRolesForPromote.join(', ')}.` })
    newRole!: string;

    // prop
    @ApiProperty({ 
        description: 'Username to assign', 
        example: 'ali_ahmadi' 
    })
    @IsOptional()
    @IsString()
    @MinLength(5)
    @MaxLength(30)
    username?: string;

    // prop
    @ApiProperty({ 
        description: 'Password to assign', 
        example: 'MyP@ssw0rd' 
    })
    @IsOptional()
    @IsString()
    @MinLength(8)
    @MaxLength(64)
    password?: string;

    // prop
    @ApiProperty({ 
        description: 'Email to assign (optional)', 
        example: 'ali@test.com', 
        required: false 
    })
    @IsOptional()
    @IsEmail() 
    email?: string;
}