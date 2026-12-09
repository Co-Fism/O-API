import { Body, Controller, Delete, Get, Headers, Inject, Injectable, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { UserService } from '../Services/User.service.js';
// import { CreateUserDto } from '../Dtos/CreateUser.dto.js';
// import { UserResponseDto } from '../Dtos/UserResponse.dto.js';
import { LoginWithEmailPassword } from '../Dtos/LoginUserWithEmailPassword.dto.js';
import { LoginWithPhonePasswordDto } from '../Dtos/LoginUserWithPhonenumberPassword.dto.js';
import { LoginWithUsernamePasswordDto } from '../Dtos/LoginUserWithUsernamePassword.dto.js';
import { RegisterCustomerDto } from '../Dtos/RegisterCustomer.dto.js';
import { CheckLoginIdentifierDto } from '../Dtos/CheckLoginIdentifier.dto.js';
import { PromoteUserDto } from '../Dtos/PromoteUser.dto.js';
import { UpdateUserDto } from '../Dtos/UpdateUser.dto.js';
import { ChangeEmailDto } from '../Dtos/ChangeEmail.dto.js';
import { ChangePasswordDto } from '../Dtos/ChangePassword.dto.js';
import { SetInitialPasswordDto } from '../Dtos/SetInitialPassword.dto.js';
import { RequestEmailOwnershipOtpDto } from '../Dtos/RequestEmailOwnershipOtp.dto.js';
import { ChangeRoleDto } from '../Dtos/ChangeRole.dto.js';
import { JwtAuthGuard } from '../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../Shared/Guards/Roles.guard.js';
import { GetUser } from '../../../../Shared/Decorators/GetUser.decorator.js';
import { Roles } from '../../../../Shared/Decorators/Roles.decorator.js';
import { UserRole } from '../../Domain/Enums/Role.enum.js';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ChangeUserLevelDto } from '../Dtos/ChangeUserLevel.dto.js';
import { ChangeUserStatusDto } from '../Dtos/ChangeUserStatus.dto.js';
@Controller('users')
@Injectable()
class UserController {
    constructor(
        @Inject(UserService)
        private readonly userService: UserService,
    ) { }

    // profile
    @UseGuards(JwtAuthGuard)
    @Throttle({ short: { limit: 20, ttl: 60000 } })
    @ApiTags('User - Profile')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Get current user profile', description: 'Returns the profile belonging to the authenticated access token.' })
    @Get('me')
    async getProfile(@GetUser('sub') userId: string) {
        return this.userService.getProfile(userId);
    }

    // // register
    // @Throttle({ short: { limit: 2, ttl: 60000 } })
    // @Post('register')
    // async register(@Body() dto: CreateUserDto): Promise<UserResponseDto> {
    //     return this.userService.register(dto);
    // }

    // register
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.USER)
    @ApiTags('User - Registration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Complete customer registration', description: 'Converts the authenticated USER account to CUSTOMER. If an email is being attached, ownership verification must be completed first.' })
    @Post('register-customer')
    async registerCustomer(@GetUser('sub') userId: string, @Body() dto: RegisterCustomerDto) {
        return this.userService.registerCustomer(userId, dto);
    }

    // login
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @ApiTags('User - Password Login')
    @ApiOperation({ summary: 'Log in with email and password', description: 'Completes password login after OTP verification. Supply the challengeId returned by OTP verification.' })
    @Post('login/email-password')
    async loginEP(@Body() dto: LoginWithEmailPassword) {
        return this.userService.loginEP(dto);
    }

    // login
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @ApiTags('User - Password Login')
    @ApiOperation({ summary: 'Log in with phone and password', description: 'Completes password login after OTP verification. Supply the challengeId returned by OTP verification.' })
    @Post('login/phone-password')
    async loginPP(@Body() dto: LoginWithPhonePasswordDto) {
        return this.userService.loginPP(dto);
    }

    // login
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @ApiTags('User - Password Login')
    @ApiOperation({ summary: 'Log in with username and password', description: 'Completes password login after OTP verification. Supply the challengeId returned by OTP verification.' })
    @Post('login/username-password')
    async loginUP(@Body() dto: LoginWithUsernamePasswordDto) {
        return this.userService.loginUP(dto);
    }

    // login
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @ApiTags('User - Password Login')
    @ApiOperation({ summary: 'Check login identifier requirements', description: 'Looks up an email, phone number, or username and reports the account role and whether password verification is required after OTP.' })
    @Post('login/check-identifier')
    async checkLoginIdentifier(@Body() dto: CheckLoginIdentifierDto) {
        return this.userService.checkLoginIdentifier(dto);
    }

    // admin
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @ApiTags('User - Administration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Promote a user account', description: 'Promotes an eligible USER or CUSTOMER account. Assigning privileged roles is restricted to authorized administrators.' })
    @Patch('admin/:id/promote')
    async promoteUser(
        @GetUser('sub') adminId: string,
        @Param('id') targetUserId: string,
        @Body() dto: PromoteUserDto,
    ) {
        return this.userService.promoteUser(adminId, targetUserId, dto);
    }

    // profile
    @Throttle({ short: { limit: 10, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.SELLER, UserRole.CUSTOMER, UserRole.USER)
    @ApiTags('User - Profile')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Update current user profile', description: 'Updates editable profile fields for the authenticated account.' })
    @Patch('me')
    async updateProfile(
        @GetUser('sub') userId: string,
        @Body() dto: UpdateUserDto
    ) {
        return this.userService.updateProfile(userId, dto);
    }

    // Verify ownership of a new email before it is attached to any account.
    @Throttle({ short: { limit: 3, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.SELLER, UserRole.CUSTOMER, UserRole.USER)
    @ApiTags('User - Email & Credentials')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Request email ownership OTP', description: 'Sends a purpose-bound verification code to the new email address. Use the returned requestId and code when changing the email.' })
    @Post('me/email/verification/otp')
    async requestEmailOwnershipOtp(
        @GetUser('sub') userId: string,
        @Body() dto: RequestEmailOwnershipOtpDto,
    ) {
        return this.userService.requestEmailOwnershipOtp(userId, dto.email);
    }

    // profile
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.SELLER, UserRole.CUSTOMER, UserRole.USER)
    @ApiTags('User - Email & Credentials')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Change current account email', description: 'Changes the email after verifying ownership of the destination address. Password-protected accounts must also provide their current password. All previous sessions are revoked and a fresh accessToken is returned.' })
    @Patch('me/email')
    async changeEmail(
        @GetUser('sub') userId: string,
        @Body() dto: ChangeEmailDto
    ) {
        return this.userService.changeEmail(userId, dto);
    }

    // Initial password setup is available only to ordinary USER/CUSTOMER accounts.
    @Throttle({ short: { limit: 3, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.USER, UserRole.CUSTOMER)
    @ApiTags('User - Email & Credentials')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Request initial password setup OTP', description: 'Available only to USER/CUSTOMER accounts that do not yet have a password. Sends a verification code to a verified contact method.' })
    @Post('me/password/otp')
    async requestPasswordSetupOtp(@GetUser('sub') userId: string) {
        return this.userService.requestPasswordSetupOtp(userId);
    }

    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.USER, UserRole.CUSTOMER)
    @ApiTags('User - Email & Credentials')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Set initial account password', description: 'Sets a password for a passwordless USER/CUSTOMER account after OTP verification. Existing sessions are revoked and a new access token is returned.' })
    @Put('me/password')
    async setInitialPassword(
        @GetUser('sub') userId: string,
        @Body() dto: SetInitialPasswordDto,
    ) {
        return this.userService.setInitialPassword(userId, dto);
    }

    // Admin/Bot recovery: revoke the password of an ordinary user/customer account.
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT)
    @ApiTags('User - Administration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Revoke a user password', description: 'Admin/Developer/Bot recovery action for USER/CUSTOMER accounts. Removes password credentials and revokes existing sessions.' })
    @Delete('admin/:id/password')
    async revokeUserPassword(
        @GetUser('sub') actorId: string,
        @Param('id') targetUserId: string,
    ) {
        return this.userService.revokeUserPassword(actorId, targetUserId);
    }

    // profile
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.SELLER)
    @ApiTags('User - Email & Credentials')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Change current password', description: 'Changes the authenticated account password after validating the current password. Existing sessions are revoked.' })
    @Patch('me/password')
    async changePassword(
        @GetUser('sub') userId: string,
        @Body() dto: ChangePasswordDto
    ) {
        return this.userService.changePassword(userId, dto);
    }

    @Throttle({ short: { limit: 10, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @ApiTags('User - Administration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Read account-control status history', description: 'Returns bounded, append-only PCCUsers status history for a target user. Requires Developer, OWNER, or HIGH_ACCESS authority.' })
    @Get('admin/:id/status-history')
    async getAccountStatusHistory(
        @GetUser('sub') actorId: string,
        @Param('id') targetUserId: string,
        @Query('beforeVersion') beforeVersion?: string,
        @Query('limit') limit?: string,
    ) {
        return this.userService.getAccountStatusHistory(
            actorId,
            targetUserId,
            beforeVersion === undefined ? undefined : Number(beforeVersion),
            limit === undefined ? 25 : Number(limit),
        );
    }

    // Account status management (all status changes require an idempotency key).
    @Throttle({ short: { limit: 10, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique key for this status-change operation (8-128 characters).' })
    @ApiTags('User - Administration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Change account status', description: 'Changes PCCUsers account-control status. Only Developer, OWNER, or HIGH_ACCESS administrators are accepted; a reason and Idempotency-Key are required.' })
    @Patch(':id/status')
    async changeAccountStatus(
        @GetUser('sub') actorId: string,
        @Param('id') targetUserId: string,
        @Body() dto: ChangeUserStatusDto,
        @Headers('idempotency-key') idempotencyKey: string,
    ) {
        return this.userService.changeAccountStatus(actorId, targetUserId, dto, idempotencyKey);
    }
    // admin
    @Throttle({ short: { limit: 10, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @ApiTags('User - Administration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Block a user account', description: 'Blocks the target account and revokes its active sessions. Requires an Idempotency-Key header.' })
    @Patch('admin/:id/block')
    @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique key for this status-change operation (8-128 characters).' })
    async blockUser(
        @GetUser('sub') adminId: string,
        @Param('id') targetUserId: string,
        @Body('reason') reason: string,
        @Headers('idempotency-key') idempotencyKey: string,
    ) {
        return this.userService.blockUser(adminId, targetUserId, reason, idempotencyKey);
    }
    // admin
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT)
    @ApiTags('User - Administration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Change user level', description: 'Changes exactly one supported customer, seller, or admin level according to the actor permissions and target role.' })
    @Patch('admin/:id/level')
    async changeUserLevel(
        @GetUser('sub') adminId: string,
        @Param('id') targetUserId: string,
        @Body() dto: ChangeUserLevelDto,
    ) {
        return this.userService.changeUserLevel(adminId, targetUserId, dto);
    }
    // admin
    @Throttle({ short: { limit: 10, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @ApiTags('User - Administration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Unblock a user account', description: 'Restores the target account to active status. Requires an Idempotency-Key header.' })
    @Patch('admin/:id/unblock')
    @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique key for this status-change operation (8-128 characters).' })
    async unblockUser(
        @GetUser('sub') adminId: string,
        @Param('id') targetUserId: string,
        @Body('reason') reason: string,
        @Headers('idempotency-key') idempotencyKey: string,
    ) {
        return this.userService.unblockUser(adminId, targetUserId, reason, idempotencyKey);
    }

    // admin
    @Throttle({ short: { limit: 10, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @ApiTags('User - Administration')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Change user role', description: 'Changes the target account role subject to role-management permissions and account transition rules.' })
    @Patch('admin/:id/role')
    async changeRole(
        @GetUser('sub') adminId: string,
        @Param('id') targetUserId: string,
        @Body() dto: ChangeRoleDto,
    ) {
        return this.userService.changeUserRole(adminId, targetUserId, dto);
    }
}

export { UserController }