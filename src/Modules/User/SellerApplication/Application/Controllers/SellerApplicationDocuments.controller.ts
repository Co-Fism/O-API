import { Controller, Delete, Get, Inject, Param, Post, Res, UploadedFile, UseGuards, UseInterceptors, BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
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
  @ApiOperation({ summary: 'Upload an encrypted private seller application document (PDF/JPEG/PNG/WebP, max 10 MB)' })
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
  @Roles(UserRole.USER, UserRole.CUSTOMER)
  delete(@GetUser('sub') userId: string, @Param('applicationId') id: string, @Param('documentId') documentId: string) {
    return this.service.deleteApplicantDocument(userId, id, documentId);
  }

  @Get('admin/seller-applications/:applicationId/documents/:documentId')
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
