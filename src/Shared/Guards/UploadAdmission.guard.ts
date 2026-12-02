import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Request, Response } from 'express';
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
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const capacity = Number.parseInt(process.env.HTTP_UPLOAD_MAX_CONCURRENT ?? '4', 10);
    const maxDurationMs = Number.parseInt(process.env.HTTP_UPLOAD_MAX_DURATION_MS ?? '120000', 10);
    let lease: RedisCapacityLease | null = null;
    lease = await this.capacity.acquire('http-file-upload', capacity, UPLOAD_LEASE_MS, () => {
      if (response.destroyed || response.writableEnded) return;
      if (!response.headersSent) {
        response.setHeader('Retry-After', '2');
        response.status(503).json({ statusCode: 503, message: 'Upload capacity lease was lost; retry shortly.' });
        // Stop Multer from continuing to buffer a request after its global
        // capacity reservation has been lost.
        response.once('finish', () => { if (!request.destroyed) request.destroy(); });
      } else if (!request.destroyed) {
        request.destroy();
      }
    });
    if (!lease) {
      response.setHeader('Retry-After', '2');
      throw new ServiceUnavailableException('Upload capacity is temporarily full. Retry shortly.');
    }

    const timeout = setTimeout(() => {
      if (response.destroyed || response.writableEnded) return;
      if (!response.headersSent) {
        response.status(408).json({ statusCode: 408, message: 'Upload request exceeded the maximum duration.' });
        response.once('finish', () => { if (!request.destroyed) request.destroy(); });
      } else if (!request.destroyed) {
        request.destroy();
      }
    }, maxDurationMs);
    timeout.unref();
    // The receive deadline protects only the inbound multipart transfer. Once the
    // body has arrived, keep the lease until image/scanner/storage work ends.
    const stopReceiveDeadline = () => clearTimeout(timeout);
    request.once('end', stopReceiveDeadline);
    const release = () => {
      clearTimeout(timeout);
      request.off('end', stopReceiveDeadline);
      void lease?.release();
    };
    response.once('finish', release);
    response.once('close', release);
    return true;
  }
}
