import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Response } from 'express';
import { RedisCapacityLimiter, type RedisCapacityLease } from '../Redis/RedisCapacityLimiter.service.js';

const UPLOAD_LEASE_MS = 120_000;

/**
 * Shared admission control for every multipart upload endpoint. This guard runs
 * before Multer's interceptor, bounding the aggregate in-memory file footprint
 * across all API replicas. It never queues excess uploads.
 */
@Injectable()
export class UploadAdmissionGuard implements CanActivate {
  constructor(private readonly capacity: RedisCapacityLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const response = context.switchToHttp().getResponse<Response>();
    const capacity = Number.parseInt(process.env.HTTP_UPLOAD_MAX_CONCURRENT ?? '6', 10);
    let lease: RedisCapacityLease | null = null;
    lease = await this.capacity.acquire('http-file-upload', capacity, UPLOAD_LEASE_MS, () => {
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
