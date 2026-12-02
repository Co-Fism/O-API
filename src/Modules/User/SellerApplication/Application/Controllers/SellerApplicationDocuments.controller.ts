import { Controller, Delete, Get, Inject, Param, Post, Res, UploadedFile, UseGuards, UseInterceptors, BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags, ApiParam, ApiBody, ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../../Shared/Guards/Roles.guard.js';
import { GetUser } from '../../../../../Shared/Decorators/GetUser.decorator.js';
import { Roles } from '../../../../../Shared/Decorators/Roles.decorator.js';
import { UserRole } from '../../../Domain/Enums/Role.enum.js';
import { SellerApplicationService } from '../Services/SellerApplication.service.js';

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

@ApiTags('User - Seller Application Documents')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('users')
export class SellerApplicationDocumentsController {
  constructor(@Inject(SellerApplicationService) private readonly service: SellerApplicationService) {}

  @Post('me/seller-applications/:applicationId/documents')
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'بارگذاری مدرک خصوصی درخواست فروشندگی', description: 'یک فایل PDF/JPEG/PNG/WebP حداکثر ۱۰ مگابایت دریافت می‌کند. محتوا با AES-256-GCM رمزگذاری و خارج از public ذخیره می‌شود. فقط متقاضی مالک درخواست در وضعیت قابل ویرایش می‌تواند بارگذاری کند.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست فروشندگی' })
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary', description: 'PDF/JPEG/PNG/WebP؛ حداکثر ۱۰ مگابایت' } } } })
  @ApiResponse({ status: 201, description: 'اطلاعات غیرحساس فایل ذخیره‌شده؛ کلید ذخیره‌سازی داخلی بازگردانده نمی‌شود.' })
  @ApiResponse({ status: 400, description: 'فایل ارسال نشده یا نوع/امضای فایل نامعتبر است.' })
  @ApiResponse({ status: 409, description: 'وضعیت درخواست اجازه تغییر مدارک نمی‌دهد.' })
  @UseInterceptors(FileInterceptor('file', {
    storage: memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE, files: 1 },
    fileFilter: (_req, file, callback) => ALLOWED.has(file.mimetype) ? callback(null, true) : callback(new BadRequestException('Only PDF, JPEG, PNG and WebP files are accepted.'), false),
  }))
  upload(@GetUser('sub') userId: string, @Param('applicationId') id: string, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('A document file is required.');
    return this.service.uploadDocument(userId, id, file);
  }

  @Get('me/seller-applications/:applicationId/documents/:documentId')
  @ApiOperation({ summary: 'دانلود مدرک خصوصی توسط متقاضی', description: 'فایل رمزگشایی‌شده را فقط برای مالک درخواست و با Cache-Control: private, no-store برمی‌گرداند.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiParam({ name: 'documentId', description: 'شناسه سند' })
  @ApiResponse({ status: 200, description: 'باینری فایل با Content-Type اصلی.' })
  @ApiResponse({ status: 404, description: 'درخواست یا سند یافت نشد.' })
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  async download(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Param('documentId') documentId: string, @Res() res: Response) {
    const document = await this.service.getApplicantDocument(userId, id, documentId);
    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Length', document.buffer.length);
    res.setHeader('Content-Disposition', 'attachment; filename="' + encodeURIComponent(document.originalName) + '"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(document.buffer);
  }

  @Delete('me/seller-applications/:applicationId/documents/:documentId')
  @ApiOperation({ summary: 'حذف مدرک بارگذاری‌شده', description: 'فقط در وضعیت‌های DRAFT، CONTACT_VERIFICATION_PENDING و CHANGES_REQUESTED؛ ابتدا مرجع سند از درخواست حذف و سپس فایل خصوصی پاک می‌شود.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiParam({ name: 'documentId', description: 'شناسه سند' })
  @ApiResponse({ status: 200, description: 'deleted=true در صورت موفقیت.' })
  @ApiResponse({ status: 409, description: 'وضعیت فعلی اجازه حذف سند نمی‌دهد.' })
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  delete(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Param('documentId') documentId: string) {
    return this.service.deleteApplicantDocument(userId, id, documentId);
  }

  @Get('admin/seller-applications/:applicationId/documents/:documentId')
  @ApiOperation({ summary: 'دانلود مدرک توسط مدیر', description: 'فقط ADMIN/DEVELOPER؛ فایل رمزگشایی‌شده با هدرهای private/no-store برمی‌گردد.' })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiParam({ name: 'documentId', description: 'شناسه سند' })
  @ApiResponse({ status: 200, description: 'باینری فایل.' })
  @ApiResponse({ status: 403, description: 'نقش مدیریتی کافی نیست.' })
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
  async adminDownload(@GetUser('sub') actorId: string, @Param('applicationId') id: string, @Param('documentId') documentId: string, @Res() res: Response) {
    const document = await this.service.getAdminDocument(actorId, id, documentId);
    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Length', document.buffer.length);
    res.setHeader('Content-Disposition', 'attachment; filename="' + encodeURIComponent(document.originalName) + '"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(document.buffer);
  }
}
