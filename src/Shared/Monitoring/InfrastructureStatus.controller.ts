import { Controller, Get, Headers, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { InfrastructureStatusService } from './InfrastructureStatus.service.js';

@ApiTags('System Status')
@Controller('status')
export class InfrastructureStatusController {
    constructor(
        private readonly status: InfrastructureStatusService,
        private readonly config: ConfigService,
    ) {}

    @Get()
    @ApiOperation({ summary: 'Get current infrastructure and API service status' })
    getStatus() {
        return this.status.getStatus();
    }

    @Get('metrics')
    @ApiHeader({ name: 'x-infra-status-key', required: true })
    @ApiOperation({ summary: 'Get protected host, container, process and disk resource metrics' })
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
