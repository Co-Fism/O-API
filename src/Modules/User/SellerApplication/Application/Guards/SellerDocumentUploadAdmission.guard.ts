import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Response } from 'express';
import { RedisCapacityLimiter, type RedisCapacityLease } from '../../../../../Shared/Redis/RedisCapacityLimiter.service.js';

const UPLOAD_LEASE_MS = 120_000;

@Injectable()
export class SellerDocumentUploadAdmissionGuard implements CanActivate {
  constructor(private readonly capacity: RedisCapacityLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const response = context.switchToHttp().getResponse<Response>();
    let lease: RedisCapacityLease | null = null;
    const uploadCapacity = Number.parseInt(process.env.SELLER_DOCUMENT_UPLOAD_CONCURRENCY ?? '4', 10);
    lease = await this.capacity.acquire('seller-document-upload', uploadCapacity, UPLOAD_LEASE_MS, () => {
      if (response.destroyed || response.writableEnded) return;
      if (!response.headersSent) {
        response.setHeader('Retry-After', '2');
        response.status(503).json({ statusCode: 503, message: 'Upload capacity lease was lost; retry shortly.' });
      } else {
        response.destroy();
      }
    });
    if (!lease) {
      response.setHeader('Retry-After', '2');
      throw new ServiceUnavailableException('Upload capacity is temporarily full. Retry shortly.');
    }

    const release = () => { void lease?.release(); };
    response.once('finish', release);
    response.once('close', release);
    return true;
  }
}
