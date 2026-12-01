import { Controller, Get, Headers, NotFoundException, Query, BadRequestException, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { timingSafeEqual } from 'node:crypto';
import { InfrastructureStatusService } from './InfrastructureStatus.service.js';
import { StructuredLogService } from './StructuredLog.service.js';
import { JwtAuthGuard } from '../Guards/JwtAuth.guard.js';
import { InfrastructureMetricsAccessGuard } from './InfrastructureMetricsAccess.guard.js';
import { RolesGuard } from '../Guards/Roles.guard.js';
import { Roles } from '../Decorators/Roles.decorator.js';
import { UserRole } from '../../Modules/User/Domain/Enums/Role.enum.js';

@ApiTags('System Status')
@Controller('status')
export class InfrastructureStatusController {
    constructor(
        private readonly status: InfrastructureStatusService,
        private readonly config: ConfigService,
        private readonly logs: StructuredLogService,
    ) {}

    @Get()
    @ApiOperation({ summary: 'Get current infrastructure and API service status' })
    getStatus() {
        return this.status.getStatus();
    }

    @Get('metrics/history')
    @UseGuards(JwtAuthGuard, RolesGuard, InfrastructureMetricsAccessGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @Throttle({
        short: { limit: 2, ttl: 60_000 },
        medium: { limit: 5, ttl: 60 * 60_000 },
        long: { limit: 20, ttl: 24 * 60 * 60_000 },
    })
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Read verified, time-bucketed infrastructure monitoring history',
        description: 'Returns aggregate resource and named-service metrics grouped into fixed time buckets, plus a bounded set of raw samples. The complete evidence chain is verified before a successful response.',
    })
    async getMetricsHistory(
        @Query('limit') limit = '500',
        @Query('range') range = '24h',
        @Query('bucket') bucket = '2h',
    ) {
        const parsedLimit = Number(limit);
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 2000) {
            throw new BadRequestException('limit must be an integer between 1 and 2000');
        }
        const allowedRanges = ['1h', '6h', '12h', '24h', '3d', '7d', '14d', '30d', '90d', '180d', '365d'];
        if (!allowedRanges.includes(range)) {
            throw new BadRequestException(`range must be one of: ${allowedRanges.join(', ')}`);
        }
        const allowedBuckets = ['5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w'];
        if (!allowedBuckets.includes(bucket)) {
            throw new BadRequestException(`bucket must be one of: ${allowedBuckets.join(', ')}`);
        }
        const rangeMs: Record<string, number> = {
            '1h': 3_600_000, '6h': 21_600_000, '12h': 43_200_000, '24h': 86_400_000,
            '3d': 259_200_000, '7d': 604_800_000, '14d': 1_209_600_000,
            '30d': 2_592_000_000, '90d': 7_776_000_000, '180d': 15_552_000_000,
            '365d': 31_536_000_000,
        };
        const bucketMs: Record<string, number> = {
            '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000,
            '2h': 7_200_000, '4h': 14_400_000, '6h': 21_600_000,
            '12h': 43_200_000, '1d': 86_400_000, '1w': 604_800_000,
        };

        // Record lookups can be undefined when noUncheckedIndexedAccess is enabled.
        const selectedRangeMs = rangeMs[range];
        const selectedBucketMs = bucketMs[bucket];
        if (selectedRangeMs === undefined || selectedBucketMs === undefined) {
            throw new BadRequestException('Invalid range or bucket');
        }
        if (selectedRangeMs / selectedBucketMs > 1000) {
            throw new BadRequestException('Selected range and bucket may produce at most 1000 time buckets');
        }
        return this.logs.getMonitoringEvidence(parsedLimit, range, bucket);
    }

    @Get('metrics')
    @UseGuards(JwtAuthGuard, RolesGuard, InfrastructureMetricsAccessGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @ApiBearerAuth()
    @ApiHeader({ name: 'x-infra-status-key', required: true })
    @ApiOperation({ summary: 'Get protected host, container, process and disk resource metrics (high-access admin, owner or developer only)' })
    getMetrics(@Headers('x-infra-status-key') suppliedKey?: string) {
        const expectedKey = this.config.get<string>('INFRA_STATUS_API_KEY');
        if (!expectedKey) throw new NotFoundException();
        if (!suppliedKey) throw new UnauthorizedException();
        const supplied = Buffer.from(suppliedKey);
        const expected = Buffer.from(expectedKey);
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
            throw new UnauthorizedException();
        }
        return this.status.getMetrics();
    }
}
