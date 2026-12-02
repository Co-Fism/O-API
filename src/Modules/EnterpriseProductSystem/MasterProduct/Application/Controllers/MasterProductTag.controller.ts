import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../../Shared/Guards/Roles.guard.js';
import { Roles } from '../../../../../Shared/Decorators/Roles.decorator.js';
import { GetUser } from '../../../../../Shared/Decorators/GetUser.decorator.js';
import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { AdminLevel } from '../../../../User/Domain/Enums/AdminLevel.enum.js';
import { MasterProductTagApplicationService, MasterProductTagActor } from '../Services/MasterProductTag.application.service.js';
import { CreateMasterProductTagDto } from '../Dtos/CreateMasterProductTag.dto.js';
import { UpdateMasterProductTagDto } from '../Dtos/UpdateMasterProductTag.dto.js';
import { MasterProductTagListQueryDto } from '../Dtos/MasterProductTagListQuery.dto.js';

@ApiTags('Enterprise Product - Tags')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.DEVELOPER)
@Controller('master-product-tags')
export class MasterProductTagController {
    constructor(private readonly service: MasterProductTagApplicationService) {}

    @Post()
    @ApiOperation({ summary: 'Create a reusable master product tag' })
    create(@Body() dto: CreateMasterProductTagDto, @GetUser() user: any) {
        return this.service.create(dto, this.actor(user));
    }

    @Get()
    @ApiOperation({ summary: 'List and search reusable tags' })
    findMany(@Query() query: MasterProductTagListQueryDto, @GetUser() user: any) {
        return this.service.findMany(query, this.actor(user));
    }

    @Patch(':id')
    @ApiOperation({ summary: 'Update or deactivate a tag' })
    update(@Param('id') id: string, @Body() dto: UpdateMasterProductTagDto, @GetUser() user: any) {
        return this.service.update(id, dto, this.actor(user));
    }

    @Delete(':id')
    @ApiOperation({ summary: 'Delete an unused tag; assigned tags must be deactivated instead' })
    async delete(@Param('id') id: string, @GetUser() user: any) {
        await this.service.delete(id, this.actor(user));
        return { deactivated: true, id };
    }

    private actor(user: any): MasterProductTagActor {
        return { id: user.sub, role: user.role, adminLevel: user.adminLevel as AdminLevel | null };
    }
}
