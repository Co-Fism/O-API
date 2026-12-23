import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../Shared/Guards/Roles.guard.js';
import { GetUser } from '../../../../Shared/Decorators/GetUser.decorator.js';
import { Roles } from '../../../../Shared/Decorators/Roles.decorator.js';
import { SellerApplicationUserRole } from '../Ports/SellerApplicationUserGateway.port.js';
import { SellerApplicationService } from '../Services/SellerApplication.service.js';
import { UploadAdmissionGuard } from '../../../../Shared/Guards/UploadAdmission.guard.js';
import { SellerDocumentKind } from '../../PCCSellerApplication/Domain/Policies/SellerApplicationVerification.policy.js';

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

@ApiTags('User - Seller Application Documents')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('users')
export class SellerApplicationDocumentsController {
  constructor(
    @Inject(SellerApplicationService)
    private readonly service: SellerApplicationService,
  ) {}

  @Post('me/seller-applications/:applicationId/documents')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'بارگذاری مدرک خصوصی درخواست فروشندگی',
    description:
      'هر بار یک فایل PDF/JPEG/PNG/WebP حداکثر ۱۰ مگابایت دریافت می‌کند؛ هر درخواست حداکثر ۵ تصویر و ۲ فایل PDF دارد. تصاویر تکراری بر اساس SHA-256 پس از نرمال‌سازی جایگزین می‌شوند و فایل‌های PDF جداگانه هستند. تصاویر با Sharp از نظر خرابی، ابعاد و سقف ۲۰ مگاپیکسل بررسی، چرخش EXIF اصلاح، به حداکثر ۳۰۰۰×۳۰۰۰ محدود و به JPEG بهینه تبدیل می‌شوند؛ PDF بدون تغییر می‌ماند. سپس محتوا با AES-256-GCM خارج از public ذخیره می‌شود.',
  })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست فروشندگی' })
  @ApiQuery({ name: 'documentKind', enum: SellerDocumentKind, required: true, description: 'نوع مدرک؛ برای سازگاری با Swagger UI علاوه بر multipart body از query نیز پذیرفته می‌شود.' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'documentKind'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'PDF/JPEG/PNG/WebP؛ حداکثر ۱۰ مگابایت؛ تصاویر حداقل ۶۴×۶۴ و حداکثر ۲۰ مگاپیکسل؛ سقف ۵ تصویر و ۲ PDF در هر درخواست',
        },
        documentKind: { type: 'string', enum: Object.values(SellerDocumentKind) },
        documentTitle: { type: 'string', maxLength: 120, description: 'برای OTHER الزامی است؛ عنوان اختصاصی مدرک تکمیلی.' },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description:
      'اطلاعات غیرحساس فایل ذخیره‌شده؛ کلید ذخیره‌سازی داخلی بازگردانده نمی‌شود.',
  })
  @ApiResponse({
    status: 400,
    description: 'فایل ارسال نشده یا نوع/امضای فایل نامعتبر است.',
  })
  @ApiResponse({
    status: 409,
    description: 'وضعیت درخواست اجازه تغییر مدارک نمی‌دهد.',
  })
  @UseGuards(UploadAdmissionGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      // The distributed admission guard runs before this interceptor, so the
      // aggregate in-memory multipart footprint is globally bounded.
      limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 2, parts: 4, fieldSize: 16 * 1024, fieldNameSize: 100, headerPairs: 100 },
      fileFilter: (_request, file, callback) => {
        if (ALLOWED.has(file.mimetype)) {
          callback(null, true);
          return;
        }

        callback(
          new BadRequestException(
            'Only PDF, JPEG, PNG and WebP files are accepted.',
          ),
          false,
        );
      },
    }),
  )
  upload(
    @GetUser('sub') userId: string,
    @Param('applicationId') applicationId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('documentKind') bodyDocumentKind: SellerDocumentKind,
    @Query('documentKind') queryDocumentKind: SellerDocumentKind,
    @Body('documentTitle') documentTitle?: string,
  ) {
    if (!file) {
      throw new BadRequestException('A document file is required.');
    }

    const documentKind = bodyDocumentKind ?? queryDocumentKind;
    if (!Object.values(SellerDocumentKind).includes(documentKind)) {
      throw new BadRequestException('A valid documentKind is required.');
    }

    return this.service.uploadDocument(userId, applicationId, file, documentKind, documentTitle);
  }

  @Get('me/seller-applications/:applicationId/verification')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({ summary: 'وضعیت مدارک و الزامات احراز هویت', description: 'مدارک موردنیاز براساس نوع کسب‌وکار و وضعیت اسکن/بررسی هر مدرک را نمایش می‌دهد.' })
  verificationRequirements(@GetUser('sub') userId: string, @Param('applicationId') applicationId: string) {
    return this.service.getVerificationRequirements(userId, applicationId);
  }

  @Post('admin/seller-applications/:applicationId/documents/:documentId/review')
  @ApiBody({ schema: { type: 'object', required: ['decision'], properties: { decision: { type: 'string', enum: ['APPROVED', 'REJECTED'] }, reason: { type: 'string', maxLength: 1000 }, acceptedAsKind: { type: 'string', enum: [SellerDocumentKind.IDENTITY_FRONT, SellerDocumentKind.IDENTITY_BACK, SellerDocumentKind.BUSINESS_LICENSE, SellerDocumentKind.COMPANY_REGISTRATION, SellerDocumentKind.OFFICIAL_GAZETTE, SellerDocumentKind.LEGAL_ESTABLISHMENT, SellerDocumentKind.REPRESENTATIVE_AUTHORITY], description: 'فقط برای تأیید مدرک OTHER و فقط یکی از مدارک الزامی نوع کسب‌وکار.' } } } })
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  @ApiOperation({ summary: 'بررسی مستقل یک مدرک', description: 'هر مدرک جداگانه تأیید یا رد می‌شود؛ برای رد، reason الزامی است. برای مدرک OTHER، بازبین می‌تواند در زمان تأیید acceptedAsKind را به یکی از مدارک الزامی نوع کسب‌وکار نگاشت کند؛ این نگاشت فقط پس از تأیید بازبین معتبر است.' })
  reviewDocument(
    @GetUser('sub') actorId: string,
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
    @Body() body: { decision: 'APPROVED' | 'REJECTED'; reason?: string; acceptedAsKind?: SellerDocumentKind },
  ) {
    return this.service.reviewDocument(actorId, applicationId, documentId, body?.decision, body?.reason, body?.acceptedAsKind);
  }

  @Get('me/seller-applications/:applicationId/documents/:documentId')
  @ApiOperation({
    summary: 'دانلود مدرک خصوصی توسط متقاضی',
    description:
      'فایل رمزگشایی‌شده را فقط برای مالک درخواست و با Cache-Control: private, no-store برمی‌گرداند.',
  })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiParam({ name: 'documentId', description: 'شناسه سند' })
  @ApiResponse({
    status: 200,
    description: 'باینری فایل با Content-Type اصلی.',
  })
  @ApiResponse({
    status: 404,
    description: 'درخواست یا سند یافت نشد.',
  })
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  async download(
    @GetUser('sub') userId: string,
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
    @Res() response: Response,
  ) {
    const document = await this.service.getApplicantDocument(
      userId,
      applicationId,
      documentId,
    );

    response.setHeader('Content-Type', document.mimeType);
    response.setHeader('Content-Length', document.buffer.length);
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="' + encodeURIComponent(document.originalName) + '"',
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    return response.send(document.buffer);
  }

  @Patch('me/seller-applications/:applicationId/documents/:documentId/preview')
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  @ApiOperation({
    summary: 'بازگرداندن مدرک ارسال‌شده به پیش‌نمایش برای ویرایش',
    description: 'فقط مالک درخواست می‌تواند مدرک سالم و اسکن‌شده‌ای را که قبلاً ارسال شده به PREVIEW برگرداند. اگر درخواست در صف بررسی یا در حال بررسی باشد، به CHANGES_REQUESTED منتقل و تخصیص بازبین آزاد می‌شود؛ سابقه ارسال و بررسی در Audit باقی می‌ماند. نسخه رمزگذاری‌شده فعلی حفظ می‌شود و بارگذاری نسخه جدید، آن را از طریق outbox پاک‌سازی می‌کند.',
  })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست متعلق به کاربر جاری' })
  @ApiParam({ name: 'documentId', description: 'شناسه مدرک ارسال‌شده' })
  @ApiResponse({ status: 200, description: 'مدرک به PREVIEW بازگشت و در صورت لزوم درخواست به CHANGES_REQUESTED منتقل شد.' })
  @ApiResponse({ status: 404, description: 'درخواست یا مدرک یافت نشد یا متعلق به کاربر جاری نیست.' })
  @ApiResponse({ status: 409, description: 'وضعیت درخواست یا مدرک اجازه بازگشت به پیش‌نمایش نمی‌دهد.' })
  returnToPreview(
    @GetUser('sub') userId: string,
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
  ) {
    return this.service.returnApplicantDocumentToPreview(userId, applicationId, documentId);
  }

  @Delete('me/seller-applications/:applicationId/documents/:documentId')
  @ApiOperation({
    summary: 'حذف مدرک بارگذاری‌شده',
    description:
      'در وضعیت‌های DRAFT، CONTACT_VERIFICATION_PENDING و CHANGES_REQUESTED مدرک حذف می‌شود. حذف مدرک ارسال‌شده در PENDING_REVIEW یا IN_REVIEW درخواست را به CHANGES_REQUESTED منتقل و تخصیص بازبین را آزاد می‌کند؛ پاک‌سازی فایل رمزگذاری‌شده از طریق outbox پایدار و قابل retry انجام می‌شود.',
  })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiParam({ name: 'documentId', description: 'شناسه سند' })
  @ApiResponse({
    status: 200,
    description: 'deleted=true؛ cleanupPending نشان می‌دهد حذف فایل خصوصی در صف پاک‌سازی پایدار قرار گرفته است.',
  })
  @ApiResponse({
    status: 409,
    description: 'وضعیت فعلی اجازه حذف سند نمی‌دهد.',
  })
  @Roles(SellerApplicationUserRole.USER, SellerApplicationUserRole.CUSTOMER)
  delete(
    @GetUser('sub') userId: string,
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
  ) {
    return this.service.deleteApplicantDocument(
      userId,
      applicationId,
      documentId,
    );
  }

  @Get('admin/seller-applications/:applicationId/documents/:documentId')
  @ApiOperation({
    summary: 'دانلود مدرک توسط مدیر',
    description:
      'فقط ADMIN/DEVELOPER؛ فایل رمزگشایی‌شده با هدرهای private/no-store برمی‌گردد.',
  })
  @ApiParam({ name: 'applicationId', description: 'شناسه درخواست' })
  @ApiParam({ name: 'documentId', description: 'شناسه سند' })
  @ApiResponse({ status: 200, description: 'باینری فایل.' })
  @ApiResponse({
    status: 403,
    description: 'نقش مدیریتی کافی نیست.',
  })
  @Roles(SellerApplicationUserRole.ADMIN, SellerApplicationUserRole.DEVELOPER)
  async adminDownload(
    @GetUser('sub') actorId: string,
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
    @Res() response: Response,
  ) {
    const document = await this.service.getAdminDocument(
      actorId,
      applicationId,
      documentId,
    );

    response.setHeader('Content-Type', document.mimeType);
    response.setHeader('Content-Length', document.buffer.length);
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="' + encodeURIComponent(document.originalName) + '"',
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    return response.send(document.buffer);
  }
}
