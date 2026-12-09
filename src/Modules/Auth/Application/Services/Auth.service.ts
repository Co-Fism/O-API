
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';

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
import { toAccountControlStatus } from '../../../User/Application/Mappers/UserAccountControlStatus.mapper.js';
import {Redis} from 'ioredis';
import { PCCUsersService } from '../../../PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js';
import { AccountControlStatus } from '../../../PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js';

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
        private readonly pccUsers: PCCUsersService,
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

    // Each OTP request receives an independent, unguessable challenge ID.
    async requestOtp(identifier: string): Promise<{ message: string; requestId: string }> {
        const normalized = this.normalizeOtpIdentifier(identifier);
        const requestId = randomUUID();
        const code = randomInt(100000, 1000000).toString();
        const otp = Otp.create(normalized.value, code, normalized.channel);

        try {
            await this.otpRepository.save(otp, requestId);
            if (normalized.channel === OtpChannel.SMS) {
                await this.notificationService.sendSmsStrict(normalized.value, `Your login code: ${code}`);
            } else {
                await this.notificationService.sendEmailStrict(normalized.value, 'Login Code', `Your login code: ${code}`);
            }
        } catch (error) {
            await this.otpRepository.deleteByRequest(requestId);
            throw error;
        }

        return { message: 'OTP sent successfully', requestId };
    }

    // Verification can consume only the exact OTP request created by this client.
    async verifyOtp(identifier: string, code: string, requestId: string): Promise<any> {
        const normalized = this.normalizeOtpIdentifier(identifier);
        const otp = await this.otpRepository.consumeByRequest(requestId, normalized.value, code);
        if (!otp) {
            this.securityLogger.securityFailure('auth.otp.verification_failed', { channel: normalized.channel });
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
            await this.pccUsers.registerUser(user.getId().toString(), toAccountControlStatus(user.getStatus().getValue()));
            if (!(await this.userRepository.markPccProvisioningReady(user.getId().toString()))) {
                throw new Error('PCC user provisioning state could not be finalized; recovery is pending.');
            }

            const userIdValue = user.getId().toString();
            const payload = { sub: userIdValue, role: user.getRole().getValue(), adminLevel: user.getAdminLevel(), jti: randomUUID(), ver: await this.tokenRevocation.getCurrentVersion(userIdValue) };
            const accessToken = await this.jwtService.signAsync(payload);
            this.securityLogger.tokensCreated({ type: 'access', reason: 'otp_registration' });

            return {
                accessToken,
                isNewUser: true,
                requiresPassword: false,
                message: 'Account created successfully.'
            };
        }

        // Backfill only identities not yet registered in PCCUsers. Existing profile state is never reset on login.
        const userIdForPcc = user.getId().toString();
        const existingPccRecord = await this.pccUsers.findByUserId(userIdForPcc);
        const hasPccProfile = await this.pccUsers.hasAccessProfile(userIdForPcc);
        if (!existingPccRecord || !hasPccProfile) {
            await this.pccUsers.registerUser(userIdForPcc, toAccountControlStatus(user.getStatus().getValue()));
        }
        if (!(await this.userRepository.markPccProvisioningReady(user.getId().toString()))) {
            throw new Error('PCC user provisioning state could not be finalized; recovery is pending.');
        }

        const pccControl = await this.pccUsers.getAccountControlProfile(user.getId().toString());
        if (!pccControl || pccControl.status !== AccountControlStatus.ACTIVE) {
            throw new UnauthorizedException('Your account is not active under PCC account-control policy.');
        }
        if (!user.canLogin()) {
            throw new UnauthorizedException('Your account is not active. Please contact support.');
        }

        const userRole = user.getRole().getValue();
        const protectedRole = [UserRole.ADMIN, UserRole.SELLER, UserRole.SUPPORT, UserRole.DEVELOPER].includes(userRole);
        const requiresPassword = Boolean(user.getPassword()) || protectedRole;
        if (requiresPassword) {
            const challengeId = randomUUID();
            const userIdValue = user.getId().toString();
            await this.redis.multi()
                .set(`login_challenge:${challengeId}`, userIdValue, 'EX', 300)
                .sadd(`login_challenges_user:${userIdValue}`, challengeId)
                .expire(`login_challenges_user:${userIdValue}`, 300)
                .exec();
            return {
                accessToken: null,
                isNewUser: false,
                requiresPassword: true,
                requiresCredentials: protectedRole,
                challengeId,
                role: userRole,
                message: 'OTP verified. Please complete password verification.'
            };
        }

        const userIdValue = user.getId().toString();
        const payload = { sub: userIdValue, role: userRole, adminLevel: user.getAdminLevel(), jti: randomUUID(), ver: await this.tokenRevocation.getCurrentVersion(userIdValue) };
        const accessToken = await this.jwtService.signAsync(payload);
        this.securityLogger.tokensCreated({ type: 'access', reason: 'otp_login' });

        return {
            accessToken,
            isNewUser: false,
            requiresPassword: false
        };
    }
}