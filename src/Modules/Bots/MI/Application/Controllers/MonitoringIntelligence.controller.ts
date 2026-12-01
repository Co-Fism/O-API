import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../../Shared/Guards/Roles.guard.js';
import { Roles } from '../../../../../Shared/Decorators/Roles.decorator.js';
import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { MonitoringIntelligenceService } from '../Services/MonitoringIntelligence.service.js';

@ApiTags('Monitoring Intelligence')
@ApiBearerAuth()
@Controller('monitoring/intelligence')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.DEVELOPER)
export class MonitoringIntelligenceController {
    constructor(private readonly intelligence: MonitoringIntelligenceService) {}

    @Get('overview')
    @ApiOperation({ summary: 'Get categorized monitoring intelligence overview' })
    @ApiQuery({ name: 'range', required: false, enum: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'] })
    overview(@Query('range') range = '24h') { return this.intelligence.overview(range); }

    @Get('errors')
    @ApiOperation({ summary: 'Analyze server, client, database and security errors' })
    @ApiQuery({ name: 'range', required: false, enum: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'] })
    errors(@Query('range') range = '24h') { return this.intelligence.errors(range); }

    @Get('slow-operations')
    @ApiOperation({ summary: 'Analyze slow database and application operations' })
    @ApiQuery({ name: 'range', required: false, enum: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'] })
    slowOperations(@Query('range') range = '24h') { return this.intelligence.slowOperations(range); }
}
