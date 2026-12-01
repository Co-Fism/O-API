import {  HttpException, HttpStatus, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import { RevocableJwtPayload, TokenRevocationService } from '../../../../Shared/Security/TokenRevocation.service.js';
import { AccountSecurityLogger } from '../../../../Shared/Security/AccountSecurityLogger.service.js';
import { JwtService } from '@nestjs/jwt';
import { IOtpRepository } from '../../Domain/Repositories/Otp.repository.interface.js';
import { Otp } from '../../Domain/Entities/Otp.entity.js';
import { OtpChannel } from '../../Domain/Enums/OtpChannel.enum.js';
import { NotificationService } from '../../../Notification/Application/Services/Notification.service.js';
import { IUserRepository } from '../../../User/Domain/Repositories/User.repository.interface.js';
import { Phonenumber } from '../../../User/Domain/ValueObjects/Phonenumber.vo.js';
import { Email } from '../../../User/Domain/ValueObjects/Email.vo.js';
import { UserTemp } from '../../../User/Domain/Entities/User.entity.js';
import { UserRole } from '../../../User/Domain/Enums/Role.enum.js';
import { UserStatus } from '../../../User/Domain/Enums/Status.enum.js';
import {Redis} from 'ioredis';

@Injectable()
export class AuthService {
    constructor(
        @Inject('IOtpRepository')
        private readonly otpRepository: IOtpRepository,
        @Inject('IUserRepository')
        private readonly userRepository: IUserRepository,
        @Inject('REDIS_CLIENT')
        private readonly redis: Redis,
        private readonly notificationService: NotificationService,
        private readonly jwtService: JwtService,
        private readonly tokenRevocation: TokenRevocationService,
        private readonly securityLogger: AccountSecurityLogger,
    ) {}

    async logout(payload: RevocableJwtPayload): Promise<{ message: string }> {
        await this.tokenRevocation.revokeToken(payload);
        this.securityLogger.tokensRevoked({
            userId: payload.sub,
            scope: 'token',
            reason: 'User logout',
        });
        return { message: 'Session revoked successfully.' };
    }

    async logoutAll(userId: string): Promise<{ message: string }> {
        await this.tokenRevocation.revokeAllUserTokens(userId);
        this.securityLogger.tokensRevoked({
            userId,
            scope: 'all',
            actorId: userId,
            reason: 'User requested logout from all sessions',
        });
        return { message: 'All sessions have been revoked. Please sign in again.' };
    }

    private normalizeOtpIdentifier(identifier: string): { value: string; channel: OtpChannel } {
        const trimmed = identifier?.trim() ?? '';
        const compactPhone = trimmed.replace(/[\s\-()]/g, '');
        if (/^(\+98|0098|98|0)?9[0-9]{9}$/.test(compactPhone)) {
            return { value: Phonenumber.create(compactPhone).getValue(), channel: OtpChannel.SMS };
        }

        return { value: Email.create(trimmed).getValue(), channel: OtpChannel.EMAIL };
    }

    // request
    async requestOtp(identifier: string): Promise<{ message: string }> {
        const normalized = this.normalizeOtpIdentifier(identifier);
        const cooldownKey = `otp_cooldown:${normalized.value}`;
        const cooldownClaimed = await this.redis.set(cooldownKey, '1', 'EX', 120, 'NX');
        if (cooldownClaimed !== 'OK') {
            throw new HttpException(
                'Please wait 2 minutes before requesting a new OTP.',
                HttpStatus.TOO_MANY_REQUESTS,
            );
        }

        const code = randomInt(100000, 1000000).toString();
        const otp = Otp.create(normalized.value, code, normalized.channel);

        try {
            await this.otpRepository.save(otp);
            if (normalized.channel === OtpChannel.SMS) {
                await this.notificationService.sendSms(normalized.value, `Your login code: ${code}`);
            } else {
                await this.notificationService.sendEmail(normalized.value, 'Login Code', `Your login code: ${code}`);
            }
        } catch (error) {
            // Release both records so a transient provider failure does not strand the user.
            await Promise.allSettled([
                this.otpRepository.deleteByTarget(normalized.value),
                this.redis.del(cooldownKey),
            ]);
            throw error;
        }

        return { message: 'OTP sent successfully' };
    }

    // verify
    async verifyOtp(identifier: string, code: string, clientIp: string): Promise<any> {
        const normalized = this.normalizeOtpIdentifier(identifier);
        const otp = await this.otpRepository.consumeByTarget(normalized.value, code, clientIp);
        if (!otp) {
            throw new UnauthorizedException('OTP is invalid, expired, already used, or has exceeded the allowed attempts.');
        }

        let user: UserTemp | null = null;
        if (otp.getChannel() === OtpChannel.SMS) {
            user = await this.userRepository.findByPhone(Phonenumber.create(normalized.value));
        } else {
            user = await this.userRepository.findByEmail(Email.create(normalized.value));
        }

        if (!user) {
            user = await UserTemp.create({
                fullname: 'New User',
                phonenumber: otp.getChannel() === OtpChannel.SMS ? normalized.value : null,
                email: otp.getChannel() === OtpChannel.EMAIL ? normalized.value : null,
                role: UserRole.USER,
                status: UserStatus.ACTIVE,
            });
            await this.userRepository.save(user);

            const userIdValue = user.getId().toString();
            const payload = { sub: userIdValue, role: user.getRole().getValue(), jti: randomUUID(), ver: await this.tokenRevocation.getCurrentVersion(userIdValue) };
            const accessToken = await this.jwtService.signAsync(payload);

            return {
                accessToken,
                isNewUser: true,
                requiresPassword: false,
                message: 'Account created successfully.'
            };
        }

        if (!user.canLogin()) {
            throw new UnauthorizedException('Your account is not active. Please contact support.');
        }

        const userRole = user.getRole().getValue();
        if (userRole === UserRole.ADMIN || userRole === UserRole.SELLER || userRole === UserRole.SUPPORT || userRole === UserRole.DEVELOPER) {
            const challengeId = randomUUID();
            await this.redis.set(`login_challenge:${challengeId}`, user.getId().toString(), 'EX', 300, 'NX');
            return {
                accessToken: null,
                isNewUser: false,
                requiresCredentials: true,
                challengeId,
                role: userRole,
                message: 'This account is protected. Please enter your password.'
            };
        }

        const userIdValue = user.getId().toString();
        const payload = { sub: userIdValue, role: userRole, jti: randomUUID(), ver: await this.tokenRevocation.getCurrentVersion(userIdValue) };
        const accessToken = await this.jwtService.signAsync(payload);

        return {
            accessToken,
            isNewUser: false,
            requiresPassword: false
        };
    }
}