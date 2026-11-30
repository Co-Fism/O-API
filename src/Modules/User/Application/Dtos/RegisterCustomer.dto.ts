import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsOptional, IsString, MinLength, MaxLength } from 'class-validator';

export class RegisterCustomerDto {
    // prop
    @ApiProperty({ 
        description: 'Full name', 
        example: 'Ali Ahmadi', 
        minLength: 3, 
        maxLength: 60 
    })
    @IsString()
    @IsNotEmpty()
    @MinLength(3)
    @MaxLength(60)
    fullName!: string;

    // prop
    @ApiProperty({ 
        description: 'Email address (optional)', 
        example: 'ali@test.com', 
        required: false,
        nullable: true
    })
    @IsEmail()
    @IsOptional()
    email?: string | null;
}