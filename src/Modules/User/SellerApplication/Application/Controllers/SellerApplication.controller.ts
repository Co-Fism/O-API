import { Body, Controller, Get, Inject, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../Shared/Guards/Roles.guard.js';
import { GetUser } from '../../../../Shared/Decorators/GetUser.decorator.js';
import { Roles } from '../../../../Shared/Decorators/Roles.decorator.js';
import { UserRole } from '../../../Domain/Enums/Role.enum.js';
import { SellerApplicationService } from '../Services/SellerApplication.service.js';
import { SaveSellerApplicationDto, RequestSellerContactOtpDto, VerifySellerContactDto, SellerApplicationDecisionDto, SellerApplicationMessageDto, CompleteSellerActivationDto } from '../Dtos/SellerApplication.dto.js';
import { SellerApplicationStatus } from '../../Infrastructure/Schemas/SellerApplication.schema.js';

@ApiTags('User - Seller Applications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('users')
export class SellerApplicationController {
  constructor(@Inject(SellerApplicationService) private readonly service: SellerApplicationService) {}

  @Post('me/seller-applications')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Create or update a seller application draft' })
  saveDraft(@GetUser('sub') userId: string, @Body() dto: SaveSellerApplicationDto) { return this.service.saveDraft(userId, dto); }

  @Get('me/seller-applications/:applicationId')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  getMyApplication(@GetUser('sub') userId: string, @Param('applicationId') id: string) { return this.service.getMyApplication(userId, id); }

  @Patch('me/seller-applications/:applicationId')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  updateDraft(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Body() dto: SaveSellerApplicationDto) { return this.service.updateDraft(userId, id, dto); }

  @Get('me/seller-applications')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  myApplications(@GetUser('sub') userId: string) { return this.service.myApplications(userId); }

  @Post('me/seller-applications/:applicationId/contact-otp')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  @Throttle({ short: { limit: 3, ttl: 60000 } })
  requestContactOtp(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Body() dto: RequestSellerContactOtpDto) { return this.service.requestContactOtp(userId, id, dto.channel); }

  @Post('me/seller-applications/:applicationId/submit')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  @Throttle({ short: { limit: 3, ttl: 60000 } })
  submit(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Body() dto: VerifySellerContactDto) { return this.service.submit(userId, id, dto.requestId, dto.code); }

  @Get('me/seller-activation')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  activationStatus(@GetUser('sub') userId: string) { return this.service.activationStatus(userId); }

  @Post('me/seller-activation/complete')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  @Throttle({ short: { limit: 3, ttl: 60000 } })
  completeActivation(@GetUser('sub') userId: string, @Body() dto: CompleteSellerActivationDto) { return this.service.completeActivation(userId, dto); }

  @Post('me/seller-activation/decline')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  declineActivation(@GetUser('sub') userId: string) { return this.service.declineActivation(userId); }

  @Get('me/seller-applications/:applicationId/messages')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  conversation(@GetUser('sub') userId: string, @Param('applicationId') id: string) { return this.service.conversation(userId, id, 'APPLICANT'); }

  @Post('me/seller-applications/:applicationId/messages')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  @Throttle({ short: { limit: 10, ttl: 60000 } })
  sendMessage(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Body() dto: SellerApplicationMessageDto) { return this.service.sendMessage(userId, id, dto, 'APPLICANT'); }

  @Get('admin/seller-applications')
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT)
  adminList(@GetUser('sub') actorId: string, @Query('status') status?: SellerApplicationStatus, @Query('page', new ParseIntPipe({ optional: true })) page = 1, @Query('limit', new ParseIntPipe({ optional: true })) limit = 25) { return this.service.adminList(actorId, status, Math.max(1, page), Math.max(1, limit)); }

  @Get('admin/seller-applications/:applicationId')
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT)
  adminDetail(@GetUser('sub') actorId: string, @Param('applicationId') id: string) { return this.service.adminDetail(actorId, id); }

  @Post('admin/seller-applications/:applicationId/review')
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT)
  assignReview(@GetUser('sub') actorId: string, @Param('applicationId') id: string) { return this.service.assignReview(actorId, id); }

  @Post('admin/seller-applications/:applicationId/request-changes')
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT)
  requestChanges(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Body() dto: SellerApplicationDecisionDto) { return this.service.requestChanges(actorId, id, dto); }

  @Post('admin/seller-applications/:applicationId/approve')
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
  approve(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Body() dto: SellerApplicationDecisionDto) { return this.service.approve(actorId, id, dto); }

  @Post('admin/seller-applications/:applicationId/reject')
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
  reject(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Body() dto: SellerApplicationDecisionDto) { return this.service.reject(actorId, id, dto); }

  @Get('admin/seller-applications/:applicationId/messages')
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT)
  adminConversation(@GetUser('sub') actorId: string, @Param('applicationId') id: string) { return this.service.conversation(actorId, id, 'SUPPORT'); }

  @Post('admin/seller-applications/:applicationId/messages')
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT)
  @Throttle({ short: { limit: 20, ttl: 60000 } })
  adminSendMessage(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Body() dto: SellerApplicationMessageDto) { return this.service.sendMessage(actorId, id, dto, 'SUPPORT'); }
}
