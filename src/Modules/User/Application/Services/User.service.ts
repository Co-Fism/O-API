import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { NotificationService } from '../../../Notification/Application/Services/Notification.service.js';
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
import { SetInitialPasswordDto } from '../Dtos/SetInitialPassword.dto.js';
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
import { PCCUsersService } from '../../../PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js';
import { toAccountControlStatus } from '../Mappers/UserAccountControlStatus.mapper.js';
import { ChangeUserAccountControlStatusUseCase } from '../../../PlatformControlCenter/Users/PCCUsers/Application/Services/ChangeUserAccountControlStatus.use-case.js';
import { GetUserAccountControlStatusHistoryUseCase } from '../../../PlatformControlCenter/Users/PCCUsers/Application/Services/GetUserAccountControlStatusHistory.use-case.js';
import { AccessScope, ActorContext, PermissionCode, UserId as PCCUserId } from '../../../PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.js';
import { PCCActorContextFactory } from '../../../PlatformControlCenter/Users/PCCUsers/Application/Services/PCCActorContextFactory.js';
import { AccountControlStatus } from '../../../PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.js';

function hashPurposeOtp(purpose: string, requestId: string, userId: string, target: string, code: string): string {
    const secret = process.env.OTP_HASH_SECRET ?? process.env.JWT_SECRET;
    if (!secret) throw new Error('OTP_HASH_SECRET (or JWT_SECRET fallback) must be configured before OTP can be used.');
    return createHmac('sha256', secret).update([purpose, requestId, userId, target, code].join(':')).digest('hex');
}

@Injectable()
export class UserService {
    constructor(
        @Inject("IUserRepository")
        private readonly userRepository: IUserRepository,
        @Inject('REDIS_CLIENT')
        private readonly redis: Redis,
        @Inject('AUTH_SESSION_REDIS_CLIENT')
        private readonly authSessionRedis: Redis,
        private readonly eventEmitter: EventEmitter2,
        private readonly jwtService: JwtService,
        private readonly idempotency: IdempotencyService,
        private readonly tokenRevocation: TokenRevocationService,
        private readonly securityLogger: AccountSecurityLogger,
        private readonly notificationService: NotificationService,
        private readonly pccUsers: PCCUsersService,
        private readonly pccActorContextFactory: PCCActorContextFactory,
        private readonly changePccAccountStatus: ChangeUserAccountControlStatusUseCase,
        private readonly getPccAccountStatusHistory: GetUserAccountControlStatusHistoryUseCase,
    ) { }

    private assertLegacyRoleLevelMutationAllowed(): void {
        const mode = (process.env.PCC_AUTHORIZATION_MODE ?? 'SHADOW').trim().toUpperCase();
        if (mode !== 'SHADOW' && mode !== 'ENFORCE') {
            throw new ServiceUnavailableException('PCC authorization mode is invalid.');
        }
        if (mode === 'ENFORCE') {
            throw new ServiceUnavailableException(
                'Legacy Role/Level mutation is disabled in PCC enforcement mode until an authenticated PCC command context is available.',
            );
        }
    }

    private async getActivePccProfileVersion(userId: string): Promise<number> {
        const control = await this.pccUsers.getAccountControlProfile(userId);
        if (!control || control.status !== AccountControlStatus.ACTIVE
            || !Number.isSafeInteger(control.version) || control.version < 1) {
            throw new UnauthorizedException('Your account is not active under PCC account-control policy.');
        }
        return control.version;
    }

    // helper
    private publishEvents(user: UserTemp): void {
        const events = user.getDomainEvents();
        for (const event of events) {
            this.eventEmitter.emit(event.constructor.name, event);
        }
        user.clearEvents();
    }

    private async ensurePccProvisioned(user: UserTemp): Promise<void> {
        const userId = user.getId().toString();
        const initialRole = user.getRole().getValue();
        if (initialRole !== UserRole.USER && initialRole !== UserRole.CUSTOMER) {
            throw new ConflictException('New identity has an unsupported initial Role for PCC provisioning.');
        }
        await this.pccUsers.registerNewUser(userId, toAccountControlStatus(user.getStatus().getValue()), initialRole);
        const markedReady = await this.userRepository.markPccProvisioningReady(userId);
        if (!markedReady) {
            throw new ConflictException('PCC user provisioning state could not be finalized; the recovery worker will retry.');
        }
    }

    private async revokeUserSessions(userId: string, reason: string, actorId?: string): Promise<void> {
        await this.authSessionRedis.eval(
            `local ids = redis.call('SMEMBERS', KEYS[1])
            for _, id in ipairs(ids) do redis.call('DEL', ARGV[1] .. id) end
            redis.call('DEL', KEYS[1])
            return #ids`,
            1,
            `login_challenges_user:${userId}`,
            'login_challenge:',
        );
        await this.tokenRevocation.revokeAllUserTokens(userId);
        this.securityLogger.tokensRevoked({
            userId,
            scope: 'all',
            ...(actorId ? { actorId } : {}),
            reason,
        });
    }

    private async issuePurposeOtp(
        purpose: 'password_setup' | 'email_ownership',
        userId: string,
        target: string,
        deliver: (code: string) => Promise<void>,
    ): Promise<{ message: string; requestId: string }> {
        const cooldownKey = `${purpose}_cooldown:${userId}`;
        const cooldownClaimed = await this.redis.set(cooldownKey, '1', 'EX', 60, 'NX');
        if (cooldownClaimed !== 'OK') {
            throw new BadRequestException('Please wait before requesting another verification code.');
        }

        const requestId = randomUUID();
        const code = randomInt(100000, 1000000).toString();
        const key = `${purpose}_otp:${requestId}`;
        const codeHash = hashPurposeOtp(purpose, requestId, userId, target, code);
        await this.redis.multi()
            .hset(key, 'userId', userId, 'target', target, 'codeHash', codeHash, 'attempts', '0')
            .expire(key, 300)
            .exec();

        try {
            await deliver(code);
        } catch (error) {
            await this.redis.del(key);
            throw error;
        }
        return { message: 'Verification code sent successfully.', requestId };
    }

    private async consumePurposeOtp(
        purpose: 'password_setup' | 'email_ownership',
        requestId: string,
        userId: string,
        target: string,
        code: string,
    ): Promise<void> {
        const key = `${purpose}_otp:${requestId}`;
        const submittedHash = hashPurposeOtp(purpose, requestId, userId, target, code);
        const result = await this.redis.eval(
            `local storedUser = redis.call('HGET', KEYS[1], 'userId')
            local storedTarget = redis.call('HGET', KEYS[1], 'target')
            local storedHash = redis.call('HGET', KEYS[1], 'codeHash')
            if not storedUser or storedUser ~= ARGV[1] or not storedTarget or storedTarget ~= ARGV[2] or not storedHash then return -1 end
            local attempts = tonumber(redis.call('HGET', KEYS[1], 'attempts') or '0')
            if attempts >= 5 then return 0 end
            local supplied = ARGV[3]
            local matched = 1
            if string.len(storedHash) ~= 64 or string.len(supplied) ~= 64 then
                matched = 0
            else
                for i = 1, 64 do
                    if string.byte(storedHash, i) ~= string.byte(supplied, i) then matched = 0 end
                end
            end
            if matched == 1 then
                redis.call('DEL', KEYS[1])
                return 1
            end
            attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
            if attempts >= 5 then redis.call('DEL', KEYS[1]) end
            return 0`,
            1,
            key,
            userId,
            target,
            submittedHash,
        );
        if (Number(result) !== 1) {
            this.securityLogger.securityFailure('auth.purpose_otp.verification_failed', { purpose });
            throw new UnauthorizedException('Verification code is invalid, expired, already used, or has exceeded the allowed attempts.');
        }
    }

    // register
    async register(dto: CreateUserDto): Promise<UserResponseDto> {
        await this.pccUsers.assertInitialUserRoleProvisioningReady('CUSTOMER');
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
        await this.ensurePccProvisioned(user);
        this.publishEvents(user);
        return UserResponseMapper.toResponse(user);
    }

    // register
    async registerCustomer(userId: string, dto: RegisterCustomerDto): Promise<{ accessToken: string; user: UserResponseDto }> {
        this.assertLegacyRoleLevelMutationAllowed();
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
            if (user.getEmail()?.getValue() !== emailVO.getValue()) {
                if (!dto.emailVerificationRequestId || !dto.emailVerificationCode) {
                    throw new BadRequestException('Verify ownership of the email address before attaching it to your account.');
                }
                await this.consumePurposeOtp(
                    'email_ownership',
                    dto.emailVerificationRequestId,
                    userId,
                    emailVO.getValue(),
                    dto.emailVerificationCode,
                );
            }
        }

        user.completeCustomerRegistration(dto.fullName, dto.email);
        await this.revokeUserSessions(userId, 'Account registered as CUSTOMER', userId);
        await this.userRepository.save(user);
        this.publishEvents(user);
        const userIdValue = user.getId().toString();
        const pccVer = await this.getActivePccProfileVersion(userIdValue);
        const accessToken = await this.jwtService.signAsync({
            sub: userIdValue,
            role: UserRole.CUSTOMER,
            pccVer,
            jti: randomUUID(),
            ver: await this.tokenRevocation.getCurrentVersion(userIdValue),
        });
        this.securityLogger.tokensCreated({ type: 'access', reason: 'customer_registration' });
        return { accessToken, user: UserResponseMapper.toResponse(user) };
    }

    // login
    async checkLoginIdentifier(dto: CheckLoginIdentifierDto): Promise<{ role: string, requiresPassword: boolean }> {
        let user = null;

        const compactIdentifier = dto.identifier.trim().replace(/[\s\-()]/g, '');
        if (/^(?:\+98|0098|98|0)?9[0-9]{9}$/.test(compactIdentifier) || /^\+[1-9][0-9]{7,14}$/.test(compactIdentifier)) {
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
        const protectedRole = [UserRole.ADMIN, UserRole.SELLER, UserRole.SUPPORT, UserRole.DEVELOPER].includes(role);
        return {
            role,
            requiresPassword: user.getPassword() !== null || protectedRole
        };
    }

    // helper
    private async handlePasswordLogin(user: UserTemp | null, plainPassword: string, challengeId?: string): Promise<{ accessToken: string, user: UserResponseDto }> {
        if (!user) {
            this.securityLogger.securityFailure('auth.password_login_failed', { reason: 'account_not_found' });
            throw new UnauthorizedException('Invalid credentials');
        }
        const isPasswordValid = await user.getPassword()?.compare(plainPassword);
        if (!isPasswordValid) {
            this.securityLogger.securityFailure('auth.password_login_failed', { reason: 'invalid_password' });
            throw new UnauthorizedException('Invalid credentials');
        }
        const userId = user.getId().toString();
        if (!challengeId) {
            throw new UnauthorizedException('You must verify your OTP before logging in with a password.');
        }
        const challengeConsumed = await this.redis.eval(
            "local value = redis.call('GET', KEYS[1]); if value and value == ARGV[1] then redis.call('DEL', KEYS[1]); redis.call('SREM', KEYS[2], ARGV[2]); return 1; end; return 0",
            2,
            `login_challenge:${challengeId}`,
            `login_challenges_user:${userId}`,
            userId,
            challengeId,
        );
        if (Number(challengeConsumed) !== 1) {
            throw new UnauthorizedException('You must verify your OTP before logging in with a password.');
        }
        // PCCUsers is the authority for account-control status; User.status is compatibility data.

        // Legacy identities are not silently migrated during login. Phase 3.3 inventory
        // and the reviewed migration gate must decide how missing PCC records are handled.
        const pccRegistry = await this.pccUsers.findByUserId(userId);
        const hasPccProfile = await this.pccUsers.hasAccessProfile(userId);
        const pccControl = await this.pccUsers.getAccountControlProfile(userId);
        if (!pccRegistry || !hasPccProfile || !pccControl || pccControl.status !== AccountControlStatus.ACTIVE) {
            throw new UnauthorizedException('Your account is not provisioned or active under PCC account-control policy.');
        }

        const userIdValue = user.getId().toString();
        const payload = {
            sub: userIdValue,
            role: user.getRole().getValue(),
            adminLevel: user.getAdminLevel(),
            jti: randomUUID(),
            ver: await this.tokenRevocation.getCurrentVersion(userIdValue),
            pccVer: pccControl.version,
        };
        const accessToken = await this.jwtService.signAsync(payload);
        this.securityLogger.tokensCreated({ type: 'access', reason: 'password_login' });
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
    async validateSellerActivationCredentials(targetUserId: string, username: string, password: string): Promise<void> {
        const targetUser = await this.userRepository.findById(UserId.createFromPlain(targetUserId));
        if (!targetUser) throw new UserNotFoundException(targetUserId);
        if (![UserRole.USER, UserRole.CUSTOMER].includes(targetUser.getRole().getValue())) {
            throw new BadRequestException('Only USER or CUSTOMER accounts can complete seller activation.');
        }
        const hasUsername = targetUser.getUsername() !== null;
        const hasPassword = targetUser.getPassword() !== null;
        if (hasUsername !== hasPassword) {
            throw new BadRequestException('Target account has incomplete credentials and must be reviewed.');
        }
        if (hasUsername && hasPassword) {
            throw new BadRequestException('Target account already has credentials.');
        }
        const usernameValue = Username.create(username);
        if (!usernameValue) throw new BadRequestException('Username is required.');
        if (await this.userRepository.existsByUsername(usernameValue)) {
            throw InvalidUsernameException.ex(UsernameErrorReason.EXISTS, username);
        }
        // Run the same domain password validation before consuming the OTP.
        const { Password } = await import('../../Domain/ValueObjects/Password.vo.js');
        await Password.create(password);
    }

    /**
     * Internal Seller Application completion projection. The caller must have
     * persisted APPROVED_ACTIVATION_PENDING -> ACTIVATION_IN_PROGRESS after
     * validating the applicant's one-time activation proof.
     */
    async completeSellerActivationFromApprovedApplication(userId: string, username: string, password: string): Promise<UserResponseDto> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);
        const control = await this.pccUsers.getAccountControlProfile(userId);
        if (!control || control.status !== AccountControlStatus.ACTIVE
            || !Number.isSafeInteger(control.version) || control.version < 1) {
            throw new ForbiddenException('Only an active PCC-governed account can complete Seller activation.');
        }
        if (user.getRole().getValue() === UserRole.SELLER) {
            return UserResponseMapper.toResponse(user);
        }
        await this.validateSellerActivationCredentials(userId, username, password);
        // Revoke old USER/CUSTOMER sessions before persisting the new legacy projection.
        await this.revokeUserSessions(userId, 'Seller Application activation', userId);
        await user.promoteToSellerFromApprovedApplication(username, password);
        await this.userRepository.save(user);
        this.publishEvents(user);
        return UserResponseMapper.toResponse(user);
    }

    async promoteUser(adminId: string, targetUserId: string, dto: PromoteUserDto): Promise<UserResponseDto> {
        this.assertLegacyRoleLevelMutationAllowed();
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

    // PCCUsers is authoritative. User.status is updated only as a compatibility projection.
    async changeAccountStatus(actorId: string, targetUserId: string, dto: ChangeUserStatusDto, idempotencyKey: string): Promise<UserResponseDto> {
        return this.idempotency.execute(
            'account-status:' + actorId,
            idempotencyKey,
            { actorId, targetUserId, status: dto.status, reason: dto.reason?.trim() || null },
            async () => {
                const targetUser = await this.userRepository.findById(UserId.createFromPlain(targetUserId));
                if (!targetUser) throw new UserNotFoundException(targetUserId);

                let actorContext: ActorContext;
                try {
                    actorContext = await this.pccActorContextFactory.create(actorId);
                } catch {
                    throw new ServiceUnavailableException('PCC actor authority is unavailable or inconsistent; account status change is denied.');
                }
                if (actorContext.isActingOn(PCCUserId.create(targetUserId))) {
                    throw new ForbiddenException('Self account-status changes are forbidden.');
                }
                if (!actorContext.authority.hasCapability('mayChangeAccountStatus')
                    || !actorContext.authority.canManage(AccessScope.create('RESOURCE', 'users', targetUserId))) {
                    throw new ForbiddenException('PCC permissions and scope do not authorize this account-status change.');
                }

                const reason = dto.reason?.trim();
                if (!reason || reason.length < 3 || reason.length > 500) {
                    throw new BadRequestException('A reason between 3 and 500 characters is required.');
                }
                const control = await this.pccUsers.getAccountControlProfile(targetUserId);
                if (!control) {
                    throw new NotFoundException('PCC account-control profile was not found; status change is denied.');
                }

                const nextStatus = toAccountControlStatus(dto.status);
                // Revoke before reactivation: otherwise previously issued JWTs could become usable again.
                if (control.status !== nextStatus && nextStatus === AccountControlStatus.ACTIVE) {
                    await this.revokeUserSessions(targetUserId, 'PCC account reactivation', actorId);
                }

                if (control.status !== nextStatus) {
                    await this.changePccAccountStatus.execute({
                        userId: targetUserId,
                        status: nextStatus,
                        reason,
                        actor: actorContext,
                        idempotencyKey,
                        expectedVersion: control.version,
                    });
                }

                const previousLegacyStatus = targetUser.getStatus().getValue();
                if (previousLegacyStatus !== dto.status) {
                    const projected = await this.userRepository.projectLegacyStatus(
                        targetUserId,
                        previousLegacyStatus,
                        dto.status,
                    );
                    if (!projected) {
                        const latest = await this.userRepository.findById(UserId.createFromPlain(targetUserId));
                        if (!latest || latest.getStatus().getValue() !== dto.status) {
                            throw new ConflictException('PCC status is committed but the legacy compatibility projection needs reconciliation.');
                        }
                    }
                }

                // PCC status is committed and enforced at the JWT boundary.
                // Redis revocation is secondary for non-active states and may be retried independently.
                if (nextStatus !== AccountControlStatus.ACTIVE && control.status !== nextStatus) {
                    try {
                        await this.revokeUserSessions(targetUserId, 'PCC account status changed to ' + nextStatus, actorId);
                    } catch {
                        this.securityLogger.securityFailure('account.status.session_revocation_deferred', {
                            actorId,
                            targetUserId,
                            newStatus: nextStatus,
                        });
                    }
                }

                const updatedTarget = await this.userRepository.findById(UserId.createFromPlain(targetUserId));
                if (!updatedTarget) throw new UserNotFoundException(targetUserId);
                this.securityLogger.statusChanged({
                    actorId,
                    actorRole: 'PCC_AUTHORIZED',
                    targetUserId,
                    previousStatus: control.status,
                    newStatus: nextStatus,
                    reason,
                });
                return UserResponseMapper.toResponse(updatedTarget);
            },
        );
    }

    async getAccountStatusHistory(actorId: string, targetUserId: string, beforeVersion?: number, limit = 25) {
        let actorContext: ActorContext;
        try {
            actorContext = await this.pccActorContextFactory.create(actorId);
        } catch {
            throw new ServiceUnavailableException('PCC actor authority is unavailable or inconsistent; status history access is denied.');
        }
        const permission = PermissionCode.create('pcc.users.account-status.history.read');
        if (!actorContext.authority.canGrant(permission)
            || !actorContext.authority.canManage(AccessScope.create('RESOURCE', 'users', targetUserId))) {
            throw new ForbiddenException('PCC permissions and scope do not authorize account-status history access.');
        }
        if (!(await this.pccUsers.hasAccessProfile(targetUserId))) {
            throw new NotFoundException('PCC account-control profile was not found.');
        }
        return this.getPccAccountStatusHistory.execute({ userId: targetUserId, ...(beforeVersion === undefined ? {} : { beforeVersion }), limit });
    }

    // Backward-compatible wrappers use the same policy and revocation path.
    async blockUser(adminId: string, targetUserId: string, reason: string, idempotencyKey: string): Promise<UserResponseDto> {
        return this.changeAccountStatus(adminId, targetUserId, { status: UserStatus.BLOCKED, reason }, idempotencyKey);
    }

    async unblockUser(adminId: string, targetUserId: string, reason: string, idempotencyKey: string): Promise<UserResponseDto> {
        return this.changeAccountStatus(adminId, targetUserId, { status: UserStatus.ACTIVE, reason }, idempotencyKey);
    }
    //
    async changeUserLevel(adminId: string, targetUserId: string, dto: ChangeUserLevelDto): Promise<UserResponseDto> {
        this.assertLegacyRoleLevelMutationAllowed();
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

        // Admin-level claims are embedded in access tokens. Revoke first so a Redis
        // outage cannot persist a privilege reduction while leaving old elevated tokens valid.
        if (dto.adminLevel !== undefined) {
            await this.tokenRevocation.revokeAllUserTokens(targetUserId);
        }
        await this.userRepository.save(targetUser);
        this.publishEvents(targetUser);

        return UserResponseMapper.toResponse(targetUser);
    }
    // admin
    async changeUserRole(adminId: string, targetUserId: string, dto: ChangeRoleDto): Promise<UserResponseDto> {
        this.assertLegacyRoleLevelMutationAllowed();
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
    private normalizeAddressAccountPhone(value: string): string {
        const ascii = value
            .replace(/[۰-۹]/gu, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
            .replace(/[٠-٩]/gu, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
        const normalized = ascii.trim().replace(/[\s().-]/gu, '');
        if (/^09[0-9]{9}$/.test(normalized)) return '+98' + normalized.slice(1);
        if (/^(?:\+98|0098|98)9[0-9]{9}$/.test(normalized)) {
            const digits = normalized.startsWith('+') ? normalized.slice(1)
                : normalized.startsWith('00') ? normalized.slice(2) : normalized;
            return '+' + digits;
        }
        if (/^\+[1-9][0-9]{7,14}$/.test(normalized)) return normalized;
        throw new UnprocessableEntityException('The account phone must be a supported Iranian number or international E.164 value.');
    }

    /**
     * Address onboarding obtains sender identity only from the authenticated account.
     * A placeholder OTP profile must be completed here so session revocation and token
     * re-issuance remain owned by User/Auth rather than Address.
     */
    async ensureAddressSenderProfile(
        userId: string,
        requestedFullName?: string,
        completeAccountProfile = true,
    ): Promise<{ fullName: string; phone: string; accessToken?: string }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);
        if (!user.canLogin()) throw new ForbiddenException('Inactive accounts cannot register delivery addresses.');

        const phone = user.getPhonenumber()?.getValue();
        if (!phone) throw new UnprocessableEntityException('A phone number on the account is required to register a delivery address.');
        const normalizedPhone = this.normalizeAddressAccountPhone(phone);

        const currentFullName = user.getFullname().getValue();
        const isPlaceholderName = currentFullName.trim().toLocaleLowerCase() === 'new user';
        const normalizedRequestedName = requestedFullName === undefined
            ? undefined
            : requestedFullName.normalize('NFC').trim().replace(/\s+/gu, ' ');
        if (requestedFullName !== undefined &&
            (!normalizedRequestedName || normalizedRequestedName.length > 100 ||
             normalizedRequestedName.toLocaleLowerCase() === 'new user' ||
             /[\u0000-\u001F\u007F]/u.test(normalizedRequestedName))) {
            throw new BadRequestException('senderFullName must be a real name containing 1-100 printable characters.');
        }
        if (isPlaceholderName && !normalizedRequestedName) {
            throw new BadRequestException('A real senderFullName is required before creating or updating this address.');
        }

        let accessToken: string | undefined;
        let resolvedSenderName = normalizedRequestedName ?? currentFullName;
        if (isPlaceholderName && completeAccountProfile) {
            user.changeFullName(normalizedRequestedName!);
            // Revoke first: if persistence fails, old sessions remain invalid (fail closed).
            await this.revokeUserSessions(userId, 'Address sender profile completed', userId);
            await this.userRepository.save(user);
            this.publishEvents(user);
            const userIdValue = user.getId().toString();
            accessToken = await this.jwtService.signAsync({
                sub: userIdValue,
                role: user.getRole().getValue(),
                adminLevel: user.getAdminLevel(),
                jti: randomUUID(),
                ver: await this.tokenRevocation.getCurrentVersion(userIdValue),
            });
            this.securityLogger.tokensCreated({ type: 'access', reason: 'address_sender_profile_completed' });
            resolvedSenderName = user.getFullname().getValue();
        }

        // A sender name is an address snapshot. Supplying it never changes an
        // already-completed account profile; only placeholder completion is gated.
        return {
            fullName: resolvedSenderName,
            phone: normalizedPhone,
            ...(accessToken ? { accessToken } : {}),
        };
    }

    async updateFullNameAndRotateToken(
        userId: string,
        fullName: string,
    ): Promise<{ message: string; accessToken: string; user: UserResponseDto }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);

        const normalizedRequestedName = fullName.normalize('NFC').trim().replace(/\s+/gu, ' ');
        if (user.getFullname().getValue() === normalizedRequestedName) {
            throw new BadRequestException('The supplied full name is already set on this account.');
        }

        user.changeFullName(fullName);
        // Revoke first: if persistence fails, old sessions remain invalid (fail closed).
        await this.revokeUserSessions(userId, 'Account full name changed', userId);
        await this.userRepository.save(user);
        this.publishEvents(user);

        const userIdValue = user.getId().toString();
        const accessToken = await this.jwtService.signAsync({
            sub: userIdValue,
            role: user.getRole().getValue(),
            adminLevel: user.getAdminLevel(),
            jti: randomUUID(),
            ver: await this.tokenRevocation.getCurrentVersion(userIdValue),
        });
        this.securityLogger.tokensCreated({ type: 'access', reason: 'account_full_name_changed' });

        return {
            message: 'Full name updated. Previous sessions were revoked; use the replacement access token.',
            accessToken,
            user: UserResponseMapper.toResponse(user),
        };
    }

    async updateProfile(userId: string, dto: UpdateUserDto): Promise<UserResponseDto> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) {
            throw new UserNotFoundException(userId);
        }

        if (dto.username) {
            user.changeUsername(dto.username);
        }
        await this.userRepository.save(user);
        this.publishEvents(user);
        return UserResponseMapper.toResponse(user);
    }

    // profile
    async changeEmail(userId: string, dto: ChangeEmailDto): Promise<{ message: string; accessToken: string; user: UserResponseDto }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);

        const currentPassword = user.getPassword();
        if (currentPassword) {
            if (!dto.password || !(await currentPassword.compare(dto.password))) {
                throw new UnauthorizedException('Invalid credentials.');
            }
        }

        const emailVO = Email.create(dto.newEmail);
        if (user.getEmail()?.equals(emailVO)) {
            throw new BadRequestException('The new email must be different from the current email.');
        }
        if (await this.userRepository.existsByEmail(emailVO)) {
            throw InvalidEmailException.ex(EmailErrorReason.EXISTS, emailVO.getValue());
        }
        if (!dto.emailVerificationRequestId || !dto.emailVerificationCode) {
            throw new BadRequestException('Verify ownership of the new email address before attaching it to your account.');
        }
        await this.consumePurposeOtp(
            'email_ownership',
            dto.emailVerificationRequestId,
            userId,
            emailVO.getValue(),
            dto.emailVerificationCode,
        );

        user.changeEmail(emailVO.getValue());
        await this.revokeUserSessions(userId, 'Account email changed', userId);
        await this.userRepository.save(user);
        this.publishEvents(user);

        const userIdValue = user.getId().toString();
        const pccVer = await this.getActivePccProfileVersion(userIdValue);
        const accessToken = await this.jwtService.signAsync({
            sub: userIdValue,
            role: user.getRole().getValue(),
            adminLevel: user.getAdminLevel(),
            pccVer,
            jti: randomUUID(),
            ver: await this.tokenRevocation.getCurrentVersion(userIdValue),
        });
        this.securityLogger.tokensCreated({ type: 'access', reason: 'email_change' });

        return {
            message: 'Email updated successfully.',
            accessToken,
            user: UserResponseMapper.toResponse(user),
        };
    }

    // Send a purpose-bound code to the new email. This code cannot be used for login or password setup.
    async requestEmailOwnershipOtp(userId: string, email: string): Promise<{ message: string; requestId: string }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);
        const emailVO = Email.create(email);
        if (await this.userRepository.existsByEmail(emailVO)
            && user.getEmail()?.getValue() !== emailVO.getValue()) {
            throw InvalidEmailException.ex(EmailErrorReason.EXISTS, emailVO.getValue());
        }
        if (user.getEmail()?.getValue() === emailVO.getValue()) {
            throw new BadRequestException('The new email must be different from the current email.');
        }
        return this.issuePurposeOtp('email_ownership', userId, emailVO.getValue(), (code) =>
            this.notificationService.sendEmailStrict(
                emailVO.getValue(),
                'Verify your email address',
                `Your email verification code is: ${code}. It expires in 5 minutes.`,
            ),
        );
    }

    // Only USER/CUSTOMER accounts without a password can start this flow.
    async requestPasswordSetupOtp(userId: string): Promise<{ message: string; requestId: string }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);
        if (![UserRole.USER, UserRole.CUSTOMER].includes(user.getRole().getValue())) {
            throw new ForbiddenException('Only USER and CUSTOMER accounts can set an initial password through this endpoint.');
        }
        if (user.getPassword()) throw new ConflictException('This account already has a password.');
        const phone = user.getPhonenumber()?.getValue();
        const email = user.getEmail()?.getValue();
        if (phone) {
            return this.issuePurposeOtp('password_setup', userId, userId, (code) =>
                this.notificationService.sendSmsStrict(phone, `Your password setup code is: ${code}. It expires in 5 minutes.`),
            );
        }
        if (email) {
            return this.issuePurposeOtp('password_setup', userId, userId, (code) =>
                this.notificationService.sendEmailStrict(email, 'Set your password', `Your password setup code is: ${code}. It expires in 5 minutes.`),
            );
        }
        throw new BadRequestException('A verified phone number or email address is required to set a password.');
    }

    async setInitialPassword(userId: string, dto: SetInitialPasswordDto): Promise<{ message: string; accessToken: string; user: UserResponseDto }> {
        const user = await this.userRepository.findById(UserId.createFromPlain(userId));
        if (!user) throw new UserNotFoundException(userId);
        if (![UserRole.USER, UserRole.CUSTOMER].includes(user.getRole().getValue())) {
            throw new ForbiddenException('Only USER and CUSTOMER accounts can set an initial password through this endpoint.');
        }
        if (user.getPassword()) throw new ConflictException('This account already has a password.');

        // Validate and hash the new password before consuming the OTP.
        // Weak passwords must not burn a valid verification code.
        await user.setInitialPassword(dto.newPassword);
        await this.consumePurposeOtp('password_setup', dto.requestId, userId, userId, dto.code);
        await this.revokeUserSessions(userId, 'Initial account password configured', userId);
        await this.userRepository.save(user);
        this.publishEvents(user);

        const pccVer = await this.getActivePccProfileVersion(userId);
        const accessToken = await this.jwtService.signAsync({
            sub: userId,
            role: user.getRole().getValue(),
            pccVer,
            jti: randomUUID(),
            ver: await this.tokenRevocation.getCurrentVersion(userId),
        });
        this.securityLogger.tokensCreated({ type: 'access', reason: 'initial_password_setup' });
        return { message: 'Password set successfully.', accessToken, user: UserResponseMapper.toResponse(user) };
    }

    // Admin/Developer/Bot recovery action. Protected roles retain mandatory credentials.
    async revokeUserPassword(actorId: string, targetUserId: string): Promise<{ message: string }> {
        const actor = await this.userRepository.findById(UserId.createFromPlain(actorId));
        const target = await this.userRepository.findById(UserId.createFromPlain(targetUserId));
        if (!actor || !target) throw new UserNotFoundException();
        const actorRole = actor.getRole().getValue();
        if (![UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT].includes(actorRole)) {
            throw new ForbiddenException('Only ADMIN, DEVELOPER, or BOT may revoke a user password.');
        }
        if (![UserRole.USER, UserRole.CUSTOMER].includes(target.getRole().getValue())) {
            throw new ForbiddenException('Password revocation is limited to USER and CUSTOMER accounts.');
        }
        if (!target.getPassword()) throw new BadRequestException('This account does not have a password.');
        target.removePassword();
        await this.revokeUserSessions(targetUserId, 'Password revoked by ' + actorRole, actorId);
        await this.userRepository.save(target);
        this.publishEvents(target);
        this.securityLogger.passwordRevoked({ actorId, actorRole, targetUserId });
        return { message: 'Password revoked successfully. The account can sign in with OTP.' };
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

