import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { IUserRepository } from '../../Domain/Repositories/User.repository.interface.js';
import { UserTemp } from '../../Domain/Entities/User.entity.js';
import { UserResponseMapper } from '../../Infrastructure/Mappers/User.mapper.js';

// DTOs
import { CreateUserDto } from '../Dtos/CreateUser.dto.js';
import { RegisterCustomerDto } from '../Dtos/RegisterCustomer.dto.js';
import { CheckLoginIdentifierDto } from '../Dtos/CheckLoginIdentifier.dto.js';
import { PromoteUserDto } from '../Dtos/PromoteUser.dto.js';
import { LoginWithEmailPassword } from '../Dtos/LoginUserWithEmailPassword.dto.js';
import { LoginWithPhonePasswordDto } from '../Dtos/LoginUserWithPhonenumberPassword.dto.js';
import { LoginWithUsernamePasswordDto } from '../Dtos/LoginUserWithUsernamePassword.dto.js';
import { UpdateUserDto } from '../Dtos/UpdateUser.dto.js';
import { ChangeEmailDto } from '../Dtos/ChangeEmail.dto.js';
import { ChangePasswordDto } from '../Dtos/ChangePassword.dto.js';
import { ChangeRoleDto } from '../Dtos/ChangeRole.dto.js';
import { UserResponseDto } from '../Dtos/UserResponse.dto.js';

// Enums & VOs
import { UserRole } from '../../Domain/Enums/Role.enum.js';
import { AdminLevel } from '../../Domain/Enums/AdminLevel.enum.js';
import { Email } from '../../Domain/ValueObjects/Email.vo.js';
import { Username } from '../../Domain/ValueObjects/Username.vo.js';
import { Phonenumber } from '../../Domain/ValueObjects/Phonenumber.vo.js';
import { UserId } from '../../Domain/ValueObjects/UserId.vo.js';

// Exceptions
import { EmailErrorReason, InvalidEmailException } from '../../Domain/Exceptions/Email.exception.js';
import { InvalidUsernameException, UsernameErrorReason } from '../../Domain/Exceptions/Username.exception.js';
import { InvalidPhonenumberException, PhonenumberErrorReason } from '../../Domain/Exceptions/Phonenumber.exception.js';
import { UserNotFoundException } from '../../Domain/Exceptions/UserNotFound.exception.js';

import { Redis } from 'ioredis';
import { InsufficientPermissionsException } from '../../Domain/Exceptions/InsufficientPermissions.exception.js';
import { ChangeUserLevelDto } from '../Dtos/ChangeUserLevel.dto.js';
import { ChangeUserStatusDto } from '../Dtos/ChangeUserStatus.dto.js';
import { UserStatus } from '../../Domain/Enums/Status.enum.js';
import { IdempotencyService } from '../../../../Shared/Security/Idempotency.service.js';
import { TokenRevocationService } from '../../../../Shared/Security/TokenRevocation.service.js';
import { AccountSecurityLogger } from '../../../../Shared/Security/AccountSecurityLogger.service.js';

function hashEmailChangeOtp(code: string): string {
    const secret = process.env.OTP_HASH_SECRET ?? process.env.JWT_SECRET;
    if (!secret) {
        throw new Error('OTP_HASH_SECRET (or JWT_SECRET fallback) must be configured before OTP can be used.');
    }
    return createHmac('sha256', secret).update(code).digest('hex');
}

@Injectable()
class UserService {
    constructor(
        @Inject("IUserRepository")
        private readonly userRepository: IUserRepository,
        @Inject('REDIS_CLIENT')
        private readonly redis: Redis,
        private readonly eventEmitter: EventEmitter2,
        private readonly jwtService: JwtService,
        private readonly idempotency: IdempotencyService,
        private readonly tokenRevocation: TokenRevocationService,
        private readonly securityLogger: AccountSecurityLogger,
    ) { }

    // helper
    private publishEvents(user: UserTemp): void {
        const events = user.getDomainEvents();
        for (const event of events) {
            this.eventEmitter.emit(event.constructor.name, event);
        }
        user.clearEvents();
    }

    private async revokeUserSessions(userId: string, reason: string, actorId?: string): Promise<void> {
        await this.tokenRevocation.revokeAllUserTokens(userId);
        this.securityLogger.tokensRevoked({
            userId,
            scope: 'all',
            ...(actorId ? { actorId } : {}),
            reason,
        });
    }

    // register
    async register(dto: CreateUserDto): Promise<UserResponseDto> {
        const emailVO = Email.create(dto.email);
        if (await this.userRepository.existsByEmail(emailVO)) {
            throw InvalidEmailException.ex(EmailErrorReason.EXISTS, dto.email);
        }

        const usernameVO = Username.create(dto.username);
        if (!usernameVO) {
            throw new BadRequestException('Username is required and cannot be empty.');
        }
        if (await this.userRepository.existsByUsername(usernameVO)) {
            throw InvalidUsernameException.ex(UsernameErrorReason.EXISTS, dto.username)
        }

        const phoneVO = Phonenumber.create(dto.phoneNumber);
        if (await this.userRepository.existsByPhone(phoneVO)) {
            throw InvalidPhonenumberException.ex(PhonenumberErrorReason.EXISTS, dto.phoneNumber);
        }

        const user = await UserTemp.create({
            username: dto.username,
            fullname: dto.fullName,
            email: dto.email,
            password: dto.password,
            phonenumber: dto.phoneNumber,
        });

        await this.userRepository.save(user);
        this.publishEvents(user);
        return UserResponseMapper.toResponse(user);
    }

    // register
    async registerCustomer(userId: string, dto: RegisterCustomerDto): Promise<{ accessToken: string; user: UserResponseDto }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);
        if (user.getRole().getValue() !== UserRole.USER) {
            throw new ForbiddenException('Only a USER account can register as CUSTOMER. CUSTOMER and privileged accounts cannot use this endpoint.');
        }

        if (dto.email) {
            const emailVO = Email.create(dto.email);
            if (await this.userRepository.existsByEmail(emailVO)
                && user.getEmail()?.getValue() !== emailVO.getValue()) {
                throw InvalidEmailException.ex(EmailErrorReason.EXISTS, emailVO.getValue());
            }
        }

        user.completeCustomerRegistration(dto.fullName, dto.email);
        await this.userRepository.save(user);
        this.publishEvents(user);
        const userIdValue = user.getId().toString();
        const accessToken = await this.jwtService.signAsync({
            sub: userIdValue,
            role: UserRole.CUSTOMER,
            jti: randomUUID(),
            ver: await this.tokenRevocation.getCurrentVersion(userIdValue),
        });
        return { accessToken, user: UserResponseMapper.toResponse(user) };
    }

    // login
    async checkLoginIdentifier(dto: CheckLoginIdentifierDto): Promise<{ role: string, requiresPassword: boolean }> {
        let user = null;

        if (/^(\+98|0098|98|0)?9[0-9]{9}$/.test(dto.identifier)) {
            user = await this.userRepository.findByPhone(Phonenumber.create(dto.identifier));
        }
        else if (dto.identifier.includes('@')) {
            user = await this.userRepository.findByEmail(Email.create(dto.identifier));
        }
        else {
            const usernameVO = Username.create(dto.identifier);
            if (usernameVO) {
                user = await this.userRepository.findByUsername(usernameVO);
            }
        }

        if (!user) throw new NotFoundException('User with this information not found.');

        const role = user.getRole().getValue();
        return {
            role,
            // Authentication method follows the account's actual credentials,
            // not its role. Passwordless customers remain OTP-first.
            requiresPassword: user.getPassword() !== null
        };
    }

    // helper
    private async handlePasswordLogin(user: UserTemp | null, plainPassword: string, challengeId?: string): Promise<{ accessToken: string, user: UserResponseDto }> {
        if (!user) {
            throw new UnauthorizedException('Invalid credentials');
        }
        const isPasswordValid = await user.getPassword()?.compare(plainPassword);
        if (!isPasswordValid) {
            throw new UnauthorizedException('Invalid credentials');
        }
        const userRole = user.getRole().getValue();
        if (userRole === UserRole.ADMIN || userRole === UserRole.SELLER || userRole === UserRole.SUPPORT || userRole === UserRole.DEVELOPER) {
            if (!challengeId) {
                throw new UnauthorizedException('You must verify your OTP before logging in with a password.');
            }
            const challengeKey = `login_challenge:${challengeId}`;
            const userId = user.getId().toString();
            const challengeConsumed = await this.redis.eval(
                "local value = redis.call('GET', KEYS[1]); if value and value == ARGV[1] then redis.call('DEL', KEYS[1]); return 1; end; return 0",
                1,
                challengeKey,
                userId,
            );

            if (Number(challengeConsumed) !== 1) {
                throw new UnauthorizedException('You must verify your OTP before logging in with a password.');
            }
        }
        if (!user.canLogin()) {
            throw new UnauthorizedException('Your account is not active. Please contact support.');
        }

        const userIdValue = user.getId().toString();
        const payload = {
            sub: userIdValue,
            role: user.getRole().getValue(),
            jti: randomUUID(),
            ver: await this.tokenRevocation.getCurrentVersion(userIdValue),
        };
        const accessToken = await this.jwtService.signAsync(payload);
        return {
            accessToken,
            user: UserResponseMapper.toResponse(user),
        };
    }

    // login
    async loginEP(dto: LoginWithEmailPassword): Promise<{ accessToken: string, user: UserResponseDto }> {
        const emailVO = Email.create(dto.email);
        const user = await this.userRepository.findByEmail(emailVO);
        return this.handlePasswordLogin(user, dto.password, dto.challengeId)
    }

    // login
    async loginPP(dto: LoginWithPhonePasswordDto): Promise<{ accessToken: string, user: UserResponseDto }> {
        const phonenumberVO = Phonenumber.create(dto.phoneNumber);
        const user = await this.userRepository.findByPhone(phonenumberVO);
        return this.handlePasswordLogin(user, dto.password, dto.challengeId)
    }

    // login
    async loginUP(dto: LoginWithUsernamePasswordDto): Promise<{ accessToken: string, user: UserResponseDto }> {
        const usernameVO = Username.create(dto.username);
        if (!usernameVO) {
            throw new UnauthorizedException('Invalid login credentials.');
        }
        const user = await this.userRepository.findByUsername(usernameVO);
        return this.handlePasswordLogin(user, dto.password, dto.challengeId)
    }

    // admin
    async promoteUser(adminId: string, targetUserId: string, dto: PromoteUserDto): Promise<UserResponseDto> {
        const admin = await this.userRepository.findById(UserId.createFromPlain(adminId));
        const targetUser = await this.userRepository.findById(UserId.createFromPlain(targetUserId));

        if (!admin || !targetUser) throw new NotFoundException('User not found.');

        const actorRole = admin.getRole().getValue();
        const isDeveloper = actorRole === UserRole.DEVELOPER;
        const isAdminOwner = actorRole === UserRole.ADMIN
            && admin.getAdminLevel() === AdminLevel.OWNER;

        if (!admin.getRole().canManageUsers()) throw new ForbiddenException();

        const targetRole = targetUser.getRole().getValue();
        if (![UserRole.USER, UserRole.CUSTOMER].includes(targetRole)) {
            throw new BadRequestException('Only USER or CUSTOMER accounts can use the promotion endpoint. Existing SELLER, ADMIN, and SUPPORT accounts must use change-role.');
        }

        // ADMIN and SUPPORT are high-rank roles: only a developer or OWNER admin may assign them.
        if ([UserRole.ADMIN, UserRole.SUPPORT].includes(dto.newRole as UserRole) && !isDeveloper && !isAdminOwner) {
            throw new ForbiddenException('Only a developer or OWNER admin may promote an account to ADMIN or SUPPORT.');
        }

        const hasUsername = targetUser.getUsername() !== null;
        const hasPassword = targetUser.getPassword() !== null;
        if (hasUsername !== hasPassword) {
            throw new BadRequestException('Target account has incomplete credentials and must be reviewed.');
        }
        if (hasUsername && hasPassword) {
            if (dto.username || dto.password) {
                throw new BadRequestException('Target account already has credentials; do not send new credentials.');
            }
        } else {
            if (!dto.username || !dto.password) {
                throw new BadRequestException('Username and password are required when promoting an account without credentials.');
            }
            const username = Username.create(dto.username);
            if (!username) {
                throw new BadRequestException('Invalid username.');
            }
            if (await this.userRepository.existsByUsername(username)) {
                throw InvalidUsernameException.ex(UsernameErrorReason.EXISTS, dto.username);
            }
            await targetUser.assignCredentials(username.getValue(), dto.password);
        }
        targetUser.promoteRole(dto.newRole, admin);

        await this.revokeUserSessions(targetUserId, 'Account promoted to ' + dto.newRole, adminId);
        await this.userRepository.save(targetUser);
        this.publishEvents(targetUser);
        return UserResponseMapper.toResponse(targetUser);
    }

    // Account status changes are idempotent and revoke all previously issued sessions.
    async changeAccountStatus(actorId: string, targetUserId: string, dto: ChangeUserStatusDto, idempotencyKey: string): Promise<UserResponseDto> {
        return this.idempotency.execute(
            'account-status:' + actorId,
            idempotencyKey,
            { actorId, targetUserId, status: dto.status, reason: dto.reason?.trim() || null },
            async () => {
                const actor = await this.userRepository.findById(UserId.createFromPlain(actorId));
                const targetUser = await this.userRepository.findById(UserId.createFromPlain(targetUserId));
                if (!actor || !targetUser) throw new UserNotFoundException();

                const previousStatus = targetUser.getStatus().getValue();
                try {
                    targetUser.changeStatus(dto.status, dto.reason, actor);
                } catch (error) {
                    this.securityLogger.securityFailure('account.status.rejected', {
                        actorId,
                        targetUserId,
                        requestedStatus: dto.status,
                        actorRole: actor.getRole().getValue(),
                    });
                    throw error;
                }
                // Revoke first: if Redis is unavailable, do not persist a status change
                // while leaving old credentials usable.
                await this.revokeUserSessions(targetUserId, 'Account status changed to ' + dto.status, actorId);
                const persisted = await this.userRepository.saveStatusChange(targetUser, previousStatus);
                if (!persisted) {
                    throw new ConflictException('Account status changed concurrently. Reload the account and retry.');
                }
                this.publishEvents(targetUser);

                this.securityLogger.statusChanged({
                    actorId,
                    actorRole: actor.getRole().getValue(),
                    targetUserId,
                    previousStatus,
                    newStatus: dto.status,
                    reason: dto.reason?.trim() || '',
                });
                return UserResponseMapper.toResponse(targetUser);
            },
        );
    }

    // Backward-compatible wrappers use the same policy and revocation path.
    async blockUser(adminId: string, targetUserId: string, reason: string, idempotencyKey: string): Promise<UserResponseDto> {
        return this.changeAccountStatus(adminId, targetUserId, { status: UserStatus.BLOCKED, reason }, idempotencyKey);
    }

    async unblockUser(adminId: string, targetUserId: string, idempotencyKey: string): Promise<UserResponseDto> {
        return this.changeAccountStatus(adminId, targetUserId, { status: UserStatus.ACTIVE }, idempotencyKey);
    }
    //
    async changeUserLevel(adminId: string, targetUserId: string, dto: ChangeUserLevelDto): Promise<UserResponseDto> {
        const admin = await this.userRepository.findById(UserId.createFromPlain(adminId));
        const targetUser = await this.userRepository.findById(UserId.createFromPlain(targetUserId));

        if (!admin || !targetUser) throw new UserNotFoundException();
        const actorRole = admin.getRole().getValue();
        const isBot = actorRole === UserRole.BOT;
        if (!admin.getRole().canManageCustomerSellerLevels()) {
            throw new InsufficientPermissionsException();
        }

        const role = targetUser.getRole().getValue();
        const supplied = [
            dto.customerLevel !== undefined,
            dto.sellerLevel !== undefined,
            dto.adminLevel !== undefined,
        ].filter(Boolean).length;
        if (supplied !== 1) {
            throw new BadRequestException('Provide exactly one level field.');
        }

        if (dto.customerLevel !== undefined) {
            if (![UserRole.CUSTOMER, UserRole.SELLER, UserRole.ADMIN, UserRole.SUPPORT].includes(role)) {
                throw new BadRequestException('customerLevel is not allowed for this role.');
            }
            targetUser.upgradeCustomerLevel(dto.customerLevel, admin);
        } else if (dto.sellerLevel !== undefined) {
            if (![UserRole.SELLER, UserRole.ADMIN].includes(role)) {
                throw new BadRequestException('sellerLevel is not allowed for this role.');
            }
            targetUser.upgradeSellerLevel(dto.sellerLevel, admin);
        } else if (dto.adminLevel !== undefined) {
            if (isBot || ![UserRole.ADMIN].includes(role) || !admin.getRole().canManageUsers()) {
                throw new BadRequestException('adminLevel can only be changed by an admin/developer for an ADMIN account.');
            }
            targetUser.changeAdminLevel(dto.adminLevel, admin);
        }

        await this.userRepository.save(targetUser);
        this.publishEvents(targetUser);

        return UserResponseMapper.toResponse(targetUser);
    }
    // admin
    async changeUserRole(adminId: string, targetUserId: string, dto: ChangeRoleDto): Promise<UserResponseDto> {
        const admin = await this.userRepository.findById(UserId.createFromPlain(adminId));
        const targetUser = await this.userRepository.findById(UserId.createFromPlain(targetUserId));
        if (!admin || !targetUser) throw new UserNotFoundException();

        const currentRole = targetUser.getRole().getValue();
        if (currentRole === UserRole.USER) {
            throw new BadRequestException('USER accounts must complete register-customer before an administrator can change their role.');
        }
        if (currentRole === UserRole.CUSTOMER && dto.newRole !== UserRole.CUSTOMER) {
            throw new BadRequestException('Promotion from CUSTOMER must use the /promote endpoint.');
        }
        targetUser.changeRole(dto.newRole, admin);
        await this.revokeUserSessions(targetUserId, 'Account role changed to ' + dto.newRole, adminId);
        await this.userRepository.save(targetUser);
        this.publishEvents(targetUser);
        return UserResponseMapper.toResponse(targetUser);
    }

    // profile
    async getProfile(userId: string): Promise<UserResponseDto> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) {
            throw new UserNotFoundException(userId);
        }
        return UserResponseMapper.toResponse(user);
    }

    // profile
    async updateProfile(userId: string, dto: UpdateUserDto): Promise<UserResponseDto> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) {
            throw new UserNotFoundException(userId);
        }

        if (dto.username) {
            user.changeUsername(dto.username);
        }
        if (dto.fullname) {
            user.changeFullName(dto.fullname);
        }

        await this.userRepository.save(user);
        this.publishEvents(user);
        return UserResponseMapper.toResponse(user);
    }

    // Issue a purpose-bound OTP for passwordless accounts. The code is exposed only
    // when the explicit local mock flag is enabled; production never returns it.
    async requestEmailChangeOtp(userId: string): Promise<{ message: string; mockCode?: string }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);
        if (user.getPassword()) {
            throw new BadRequestException('This account must verify email changes with its password.');
        }
        const phone = user.getPhonenumber()?.getValue();
        if (!phone) throw new BadRequestException('No registered phone number is available for verification.');
        if (process.env.NODE_ENV === 'production') {
            throw new ServiceUnavailableException('SMS delivery is not configured. Email changes for passwordless accounts are unavailable until an SMS provider is configured.');
        }
        if (process.env.OTP_MOCK_ENABLED !== 'true') {
            throw new ServiceUnavailableException('Local OTP mock is disabled. Set OTP_MOCK_ENABLED=true in development to test this flow.');
        }

        const key = `email_change_otp:${userId}`;
        const cooldownKey = `email_change_otp_cooldown:${userId}`;
        const cooldownClaimed = await this.redis.set(cooldownKey, '1', 'EX', 120, 'NX');
        if (cooldownClaimed !== 'OK') {
            throw new BadRequestException('Please wait before requesting another verification code.');
        }

        const code = randomInt(100000, 1000000).toString();
        const codeHash = hashEmailChangeOtp(code);
        await this.redis
            .multi()
            .set(key, codeHash, 'EX', 300)
            .del(`${key}:attempts`)
            .exec();

        // Local-only mock delivery: no SMS provider is required for development.
        return { message: `Local mock OTP generated for registered phone ${phone} (5-minute expiry).`, mockCode: code };
    }

    // profile
    async changeEmail(userId: string, dto: ChangeEmailDto): Promise<UserResponseDto> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);

        const currentPassword = user.getPassword();
        if (currentPassword) {
            if (!dto.password || !(await currentPassword.compare(dto.password))) {
                throw new UnauthorizedException('Invalid credentials.');
            }
        } else {
            if (!dto.otpCode || !/^\d{6}$/.test(dto.otpCode)) {
                throw new UnauthorizedException('A valid phone verification code is required.');
            }
            const key = `email_change_otp:${userId}`;
            const attemptsKey = `${key}:attempts`;
            const submittedHash = hashEmailChangeOtp(dto.otpCode);
            const consumeResult = await this.redis.eval(
                `local stored = redis.call('GET', KEYS[1])
                if not stored then return -1 end
                local supplied = ARGV[1]
                local matched = 1
                if string.len(stored) ~= 64 or string.len(supplied) ~= 64 then
                    matched = 0
                else
                    for i = 1, 64 do
                        if string.byte(stored, i) ~= string.byte(supplied, i) then matched = 0 end
                    end
                end
                if matched == 1 then
                    redis.call('DEL', KEYS[1], KEYS[2])
                    return 1
                end
                local attempts = redis.call('INCR', KEYS[2])
                if attempts == 1 then redis.call('EXPIRE', KEYS[2], 300) end
                if attempts >= 5 then redis.call('DEL', KEYS[1]) end
                return 0`,
                2,
                key,
                attemptsKey,
                submittedHash,
            );
            if (Number(consumeResult) !== 1) {
                throw new UnauthorizedException('Invalid, expired, or already consumed verification code.');
            }
        }

        const emailVO = Email.create(dto.newEmail);
        if (user.getEmail()?.equals(emailVO)) {
            throw new BadRequestException('The new email must be different from the current email.');
        }
        if (await this.userRepository.existsByEmail(emailVO)) {
            throw InvalidEmailException.ex(EmailErrorReason.EXISTS, emailVO.getValue());
        }

        user.changeEmail(emailVO.getValue());
        await this.revokeUserSessions(userId, 'Account email changed', userId);
        await this.userRepository.save(user);
        if (!currentPassword) {
            await this.redis.del(`email_change_otp:${userId}`, `email_change_otp:${userId}:attempts`);
        }
        this.publishEvents(user);
        return UserResponseMapper.toResponse(user);
    }

    // profile
    async changePassword(userId: string, dto: ChangePasswordDto): Promise<{ message: string }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) {
            throw new UserNotFoundException(userId);
        }

        await user.changePassword(dto.currentPassword, dto.newPassword);
        await this.revokeUserSessions(userId, 'Account password changed', userId);
        await this.userRepository.save(user);
        this.publishEvents(user);
        return { message: 'Password changed successfully. Please log in again' };
    }
}

export { UserService }