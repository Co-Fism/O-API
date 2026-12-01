import { Controller, Get, Headers, NotFoundException, Query, BadRequestException, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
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
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Read verified infrastructure monitoring history and aggregate statistics for the admin dashboard',
        description: 'Reads the append-only monitoring evidence file, verifies its SHA-256 chain and configured HMAC signatures, and returns recent samples plus averages, minimums and maximums.',
    })
    async getMetricsHistory(@Query('limit') limit?: string, @Query('range') range = '24h') {
        const parsedLimit = limit === undefined ? 1000 : Number(limit);
        if (limit !== undefined && (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 10000)) {
            throw new BadRequestException('limit must be an integer between 1 and 10000');
        }
        const allowedRanges = ['1h', '6h', '12h', '24h', '7d', '30d', '90d', 'all'];
        if (!allowedRanges.includes(range)) {
            throw new BadRequestException(`range must be one of: ${allowedRanges.join(', ')}`);
        }
        return this.logs.getMonitoringEvidence(parsedLimit, range);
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
