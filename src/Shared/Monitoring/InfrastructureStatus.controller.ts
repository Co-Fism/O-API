import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InfrastructureStatusService } from './InfrastructureStatus.service.js';

@ApiTags('System Status')
@Controller('status')
export class InfrastructureStatusController {
    constructor(private readonly status: InfrastructureStatusService) {}

    @Get()
    @ApiOperation({ summary: 'Get current infrastructure and API service status' })
    getStatus() {
        return this.status.getStatus();
    }
}
