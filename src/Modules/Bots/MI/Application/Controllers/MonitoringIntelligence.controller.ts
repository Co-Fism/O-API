import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../../../Shared/Guards/JwtAuth.guard.js';
import { MIAdminAccessGuard } from '../../Infrastructure/Security/MIAdminAccess.guard.js';
import { MonitoringIntelligenceService } from '../Services/MonitoringIntelligence.service.js';
import { MonitoringAIService } from '../Services/MonitoringAI.service.js';

@ApiTags('Monitoring Intelligence / AI')
@ApiBearerAuth()
@Controller('monitoring/intelligence')
@UseGuards(JwtAuthGuard, MIAdminAccessGuard)
export class MonitoringIntelligenceController {
    constructor(
        private readonly intelligence: MonitoringIntelligenceService,
        private readonly ai: MonitoringAIService,
    ) {}

    @Get('overview')
    @ApiOperation({ summary: 'Get local categorized monitoring intelligence overview' })
    @ApiQuery({ name: 'range', required: false, enum: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'] })
    overview(@Query('range') range = '24h') { return this.intelligence.overview(range); }

    @Get('errors')
    @ApiOperation({ summary: 'Analyze server, client, database and security errors locally' })
    @ApiQuery({ name: 'range', required: false, enum: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'] })
    errors(@Query('range') range = '24h') { return this.intelligence.errors(range); }

    @Get('slow-operations')
    @ApiOperation({ summary: 'Analyze slow database and application operations locally' })
    @ApiQuery({ name: 'range', required: false, enum: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'] })
    slowOperations(@Query('range') range = '24h') { return this.intelligence.slowOperations(range); }

    @Get('ai-analysis')
    @ApiOperation({ summary: 'Run local analysis and optionally offload bounded aggregates to external AI; local monitoring remains available on provider failure' })
    @ApiQuery({ name: 'range', required: false, enum: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'] })
    aiAnalysis(@Query('range') range = '24h') { return this.ai.analyze(range); }
}
