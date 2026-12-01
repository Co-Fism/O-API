import { Body, Controller, Delete, Get, Headers, Inject, Injectable, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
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
@ApiTags('User')
@ApiBearerAuth()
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
    @Post('register-customer')
    async registerCustomer(@GetUser('sub') userId: string, @Body() dto: RegisterCustomerDto) {
        return this.userService.registerCustomer(userId, dto);
    }

    // login
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @Post('login/email-password')
    async loginEP(@Body() dto: LoginWithEmailPassword) {
        return this.userService.loginEP(dto);
    }

    // login
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @Post('login/phone-password')
    async loginPP(@Body() dto: LoginWithPhonePasswordDto) {
        return this.userService.loginPP(dto);
    }

    // login
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @Post('login/username-password')
    async loginUP(@Body() dto: LoginWithUsernamePasswordDto) {
        return this.userService.loginUP(dto);
    }

    // login
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @Post('login/check-identifier')
    async checkLoginIdentifier(@Body() dto: CheckLoginIdentifierDto) {
        return this.userService.checkLoginIdentifier(dto);
    }

    // admin
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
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
    @Post('me/email/verification/otp')
    async requestEmailOwnershipOtp(
        @GetUser('sub') userId: string,
        @Body() dto: RequestEmailOwnershipOtpDto,
    ) {
        return this.userService.requestEmailOwnershipOtp(userId, dto.email);
    }

    // Request phone OTP for passwordless email changes
    @Throttle({ short: { limit: 3, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.SELLER, UserRole.CUSTOMER, UserRole.USER)
    @Post('me/email/otp')
    async requestEmailChangeOtp(@GetUser('sub') userId: string) {
        return this.userService.requestEmailChangeOtp(userId);
    }

    // profile
    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.SELLER, UserRole.CUSTOMER, UserRole.USER)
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
    @Post('me/password/otp')
    async requestPasswordSetupOtp(@GetUser('sub') userId: string) {
        return this.userService.requestPasswordSetupOtp(userId);
    }

    @Throttle({ short: { limit: 5, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.USER, UserRole.CUSTOMER)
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
    @Patch('me/password')
    async changePassword(
        @GetUser('sub') userId: string,
        @Body() dto: ChangePasswordDto
    ) {
        return this.userService.changePassword(userId, dto);
    }

    // Account status management (all status changes require an idempotency key).
    @Throttle({ short: { limit: 10, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT, UserRole.SUPPORT)
    @ApiOperation({ summary: 'Change account status with idempotent request handling' })
    @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique key for this status-change operation (8-128 characters).' })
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
    @Roles(UserRole.ADMIN)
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
    @ApiOperation({ summary: 'Change user level (Customer/Seller/Admin)' })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT)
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
    @Roles(UserRole.ADMIN)
    @Patch('admin/:id/unblock')
    @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique key for this status-change operation (8-128 characters).' })
    async unblockUser(
        @GetUser('sub') adminId: string,
        @Param('id') targetUserId: string,
        @Headers('idempotency-key') idempotencyKey: string,
    ) {
        return this.userService.unblockUser(adminId, targetUserId, idempotencyKey);
    }

    // admin
    @Throttle({ short: { limit: 10, ttl: 60000 } })
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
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