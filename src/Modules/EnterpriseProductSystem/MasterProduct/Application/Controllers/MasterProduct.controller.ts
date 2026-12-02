import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../../Shared/Guards/Roles.guard.js';
import { Roles } from '../../../../../Shared/Decorators/Roles.decorator.js';
import { GetUser } from '../../../../../Shared/Decorators/GetUser.decorator.js';
import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { AdminLevel } from '../../../../User/Domain/Enums/AdminLevel.enum.js';
import { MasterProductApplicationService, MasterProductActor } from '../Services/MasterProduct.application.service.js';
import { CreateMasterProductDto } from '../Dtos/CreateMasterProduct.dto.js';
import { UpdateMasterProductDto } from '../Dtos/UpdateMasterProduct.dto.js';
import { MasterProductListQueryDto } from '../Dtos/MasterProductListQuery.dto.js';
import { ChangeMasterProductStatusDto } from '../Dtos/ChangeMasterProductStatus.dto.js';

@ApiTags('Enterprise Product - Master Products')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.DEVELOPER)
@Controller('master-products')
export class MasterProductController {
    constructor(private readonly service: MasterProductApplicationService) {}

    @Post()
    @ApiOperation({ summary: 'Create a canonical master product' })
    create(@Body() dto: CreateMasterProductDto, @GetUser() user: any) {
        const input = {
            ...dto,
            expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        };
        return this.service.create(input, this.actor(user));
    }

    @Get()
    @ApiOperation({ summary: 'Search and list master products with indexed filters, pagination and field selection' })
    findMany(@Query() query: MasterProductListQueryDto, @GetUser() user: any) {
        const { createdFrom, createdTo, ...filters } = query;
        return this.service.findMany({
            ...filters,
            ...(createdFrom ? { createdFrom: new Date(createdFrom) } : {}),
            ...(createdTo ? { createdTo: new Date(createdTo) } : {}),
        }, this.actor(user));
    }

    @Get(':id')
    @ApiOperation({ summary: 'Get one master product; use fields to select response properties' })
    findOne(@Param('id') id: string, @Query('fields') fields: string | undefined, @GetUser() user: any) {
        return this.service.getById(id, this.actor(user), fields?.split(',').map((field) => field.trim()).filter(Boolean));
    }

    @Patch(':id')
    @ApiOperation({ summary: 'Update master product details and tag associations' })
    update(@Param('id') id: string, @Body() dto: UpdateMasterProductDto, @GetUser() user: any) {
        const { expiresAt, ...details } = dto;
        return this.service.update(id, {
            ...details,
            ...(expiresAt === undefined ? {} : { expiresAt: expiresAt ? new Date(expiresAt) : null }),
        }, this.actor(user));
    }

    @Patch(':id/status')
    @ApiOperation({ summary: 'Change master product lifecycle status; OUT_OF_STOCK is inventory-managed' })
    changeStatus(@Param('id') id: string, @Body() dto: ChangeMasterProductStatusDto, @GetUser() user: any) {
        return this.service.changeStatus(id, dto.status, this.actor(user));
    }

    @Delete(':id')
    @ApiOperation({ summary: 'Delete a master product only when inventory deletion policy confirms zero stock' })
    async delete(@Param('id') id: string, @GetUser() user: any) {
        await this.service.delete(id, this.actor(user));
        return { deleted: true, id };
    }

    private actor(user: any): MasterProductActor {
        return {
            id: user.sub,
            role: user.role,
            adminLevel: user.adminLevel as AdminLevel | null,
        };
    }
}
