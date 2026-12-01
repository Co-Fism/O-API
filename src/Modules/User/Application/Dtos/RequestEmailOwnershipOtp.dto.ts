import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty } from 'class-validator';

export class RequestEmailOwnershipOtpDto {
    @ApiProperty({ description: 'Email address whose ownership must be proven', example: 'user@example.com' })
    @IsEmail()
    @IsNotEmpty()
    email!: string;
}
