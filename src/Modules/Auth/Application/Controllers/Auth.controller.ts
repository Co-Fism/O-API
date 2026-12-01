import { Body, Controller, Post, Inject, UseGuards, Ip } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from '../Services/Auth.service.js';
import { RequestOtpDto } from '../Dtos/RequestOtp.dto.js';
import { VerifyOtpDto } from '../Dtos/VerifyOtp.dto.js';
import { JwtAuthGuard } from '../../../../Shared/Guards/JwtAuth.guard.js';
import { GetUser } from '../../../../Shared/Decorators/GetUser.decorator.js';
import { RevocableJwtPayload } from '../../../../Shared/Security/TokenRevocation.service.js';
@ApiTags('Auth')
@ApiBearerAuth()
@Controller('auth')
export class AuthController {
    constructor(@Inject(AuthService) private readonly authService: AuthService) {}

    @UseGuards(JwtAuthGuard)
    @Post('logout')
    async logout(@GetUser() payload: RevocableJwtPayload) {
        return this.authService.logout(payload);
    }

    @UseGuards(JwtAuthGuard)
    @Post('logout-all')
    async logoutAll(@GetUser('sub') userId: string) {
        return this.authService.logoutAll(userId);
    }

    // otp
    @ApiOperation({ summary: 'Request OTP for login/register' })
    @Throttle({ short: { limit: 3, ttl: 60000 } })
    @Post('otp/request')
    async requestOtp(@Body() dto: RequestOtpDto) {
        return this.authService.requestOtp(dto.identifier);
    }

    // verify
    @ApiOperation({ summary: 'Verify OTP and login/register' })
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @Post('otp/verify')
    async verifyOtp(@Body() dto: VerifyOtpDto, @Ip() clientIp: string) {
        return this.authService.verifyOtp(dto.identifier, dto.code, clientIp);
    }
}