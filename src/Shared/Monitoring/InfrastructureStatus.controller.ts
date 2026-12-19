import { Controller, Get, Headers, NotFoundException, Query, BadRequestException, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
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

    private assertInfraStatusKey(suppliedKey?: string): void {
        const expectedKey = this.config.get<string>('INFRA_STATUS_API_KEY');
        if (!expectedKey) throw new NotFoundException();
        if (!suppliedKey) throw new UnauthorizedException();
        const supplied = Buffer.from(suppliedKey);
        const expected = Buffer.from(expectedKey);
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
            throw new UnauthorizedException();
        }
    }

    @Get()
    @Throttle({
        short: { limit: 3, ttl: 60_000 },
        medium: { limit: 10, ttl: 60 * 60_000 }
    })
    @ApiOperation({ summary: 'Get current infrastructure and API service status' })
    getStatus() {
        return this.status.getStatus();
    }

    @Get('metrics/history')
    @UseGuards(JwtAuthGuard, RolesGuard, InfrastructureMetricsAccessGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @Throttle({
        short: { limit: 2, ttl: 60_000 },
        medium: { limit: 3, ttl: 60 * 60_000 },
        long: { limit: 10, ttl: 24 * 60 * 60_000 },
    })
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Read compact, verified infrastructure monitoring history',
        description: 'Returns aggregates and time buckets by default. Raw samples are excluded unless includeSamples=true; the full evidence chain is verified before a successful response.',
    })
    @ApiQuery({ name: 'range', required: false, enum: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'], example: '24h' })
    @ApiQuery({ name: 'bucket', required: false, enum: ['15m', '30m', '1h', '2h', '6h', '12h', '1d'], example: '2h' })
    @ApiQuery({ name: 'limit', required: false, type: Number, minimum: 1, maximum: 20, example: 20, description: 'Maximum raw samples; only applied when includeSamples=true.' })
    @ApiQuery({ name: 'includeSamples', required: false, type: Boolean, example: false, description: 'Include a bounded sample list. Defaults to false to keep the response small.' })
    async getMetricsHistory(
        @Query('limit') limit = '20',
        @Query('range') range = '24h',
        @Query('bucket') bucket = '2h',
        @Query('includeSamples') includeSamples = 'false',
    ) {
        const parsedLimit = Number(limit);
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 20) {
            throw new BadRequestException('limit must be an integer between 1 and 20');
        }
        const allowedRanges = ['1h', '6h', '12h', '24h', '3d', '7d', '30d'];
        if (!allowedRanges.includes(range)) {
            throw new BadRequestException(`range must be one of: ${allowedRanges.join(', ')}`);
        }
        const allowedBuckets = ['15m', '30m', '1h', '2h', '6h', '12h', '1d'];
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
            '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000,
            '2h': 7_200_000, '6h': 21_600_000, '12h': 43_200_000, '1d': 86_400_000,
        };

        // Record lookups can be undefined when noUncheckedIndexedAccess is enabled.
        const selectedRangeMs = rangeMs[range];
        const selectedBucketMs = bucketMs[bucket];
        if (selectedRangeMs === undefined || selectedBucketMs === undefined) {
            throw new BadRequestException('Invalid range or bucket');
        }
        if (selectedRangeMs / selectedBucketMs > 100) {
            throw new BadRequestException('Selected range and bucket may produce at most 100 time buckets');
        }
        if (includeSamples !== 'true' && includeSamples !== 'false') {
            throw new BadRequestException('includeSamples must be true or false');
        }
        return this.logs.getMonitoringEvidence(parsedLimit, range, bucket, includeSamples === 'true');
    }


    @Get('metrics/load-test-sample')
    @UseGuards(JwtAuthGuard, RolesGuard, InfrastructureMetricsAccessGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @Throttle({
        short: { limit: 60, ttl: 60_000 },
        medium: { limit: 600, ttl: 60 * 60_000 },
        long: { limit: 3000, ttl: 24 * 60 * 60_000 },
    })
    @ApiBearerAuth()
    @ApiHeader({ name: 'x-infra-status-key', required: true })
    @ApiOperation({
        summary: 'Collect a protected live sample for controlled load-test capacity analysis',
        description: 'Measures API-process event-loop lag and MongoDB/Redis ping round-trip latency. Restricted to high-access infrastructure operators and requires the infrastructure status key.',
    })
    async getLoadTestSample(@Headers('x-infra-status-key') suppliedKey?: string) {
        this.assertInfraStatusKey(suppliedKey);
        return this.status.getLoadTestSample();
    }

    @Get('metrics')
    @Throttle({
        short: { limit: 5, ttl: 60_000 },
        medium: { limit: 10, ttl: 60 * 60_000 }
    })
    @UseGuards(JwtAuthGuard, RolesGuard, InfrastructureMetricsAccessGuard)
    @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
    @ApiBearerAuth()
    @ApiHeader({ name: 'x-infra-status-key', required: true })
    @ApiOperation({ summary: 'Get protected host, container, process and disk resource metrics (high-access admin, owner or developer only)' })
    getMetrics(@Headers('x-infra-status-key') suppliedKey?: string) {
        this.assertInfraStatusKey(suppliedKey);
        return this.status.getMetrics();
    }
}
