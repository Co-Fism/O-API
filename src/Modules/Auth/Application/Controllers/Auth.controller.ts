import { Body, Controller, Post, Inject, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from '../Services/Auth.service.js';
import { RequestOtpDto } from '../Dtos/RequestOtp.dto.js';
import { VerifyOtpDto } from '../Dtos/VerifyOtp.dto.js';
import { JwtAuthGuard } from '../../../../Shared/Guards/JwtAuth.guard.js';
import { GetUser } from '../../../../Shared/Decorators/GetUser.decorator.js';
import { RevocableJwtPayload } from '../../../../Shared/Security/TokenRevocation.service.js';
@Controller('auth')
export class AuthController {
    constructor(@Inject(AuthService) private readonly authService: AuthService) {}

    @ApiTags('Auth - Sessions')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Log out current session', description: 'Revokes the access token used for this request. Requires a valid Bearer token.' })
    @UseGuards(JwtAuthGuard)
    @Post('logout')
    async logout(@GetUser() payload: RevocableJwtPayload) {
        return this.authService.logout(payload);
    }

    @ApiTags('Auth - Sessions')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Log out from all devices', description: 'Revokes all active sessions and outstanding login challenges for the authenticated account.' })
    @UseGuards(JwtAuthGuard)
    @Post('logout-all')
    async logoutAll(@GetUser('sub') userId: string) {
        return this.authService.logoutAll(userId);
    }

    // otp
    @ApiTags('Auth - OTP')
    @ApiOperation({ summary: 'Request login OTP', description: 'Sends a six-digit one-time code to the supplied email address or phone number. The response includes a requestId that must be sent to the verification endpoint. Example identifier: ali@example.com or 09123456789.' })
    @Throttle({ short: { limit: 3, ttl: 60000 } })
    @Post('otp/request')
    async requestOtp(@Body() dto: RequestOtpDto) {
        return this.authService.requestOtp(dto.identifier);
    }

    // verify
    @ApiTags('Auth - OTP')
    @ApiOperation({ summary: 'Verify OTP and authenticate', description: 'Verifies the code using the requestId returned by the OTP request endpoint. Depending on the account security policy, the response either contains an access token or a challengeId that must be completed with password login.' })
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @Post('otp/verify')
    async verifyOtp(@Body() dto: VerifyOtpDto) {
        return this.authService.verifyOtp(dto.identifier, dto.code, dto.requestId);
    }
}