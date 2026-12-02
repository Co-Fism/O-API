import {
  Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { GetUser } from '../../../../../Shared/Decorators/GetUser.decorator.js';
import { Roles } from '../../../../../Shared/Decorators/Roles.decorator.js';
import { JwtAuthGuard } from '../../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../../Shared/Guards/Roles.guard.js';
import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import {
  SellerStatus, SellerVerificationStatus,
} from '../../Domain/Enums/SellerStatus.enum.js';
import { SellerApplicationService } from '../Services/Seller.application.service.js';
import type { SellerActor } from '../Services/Seller.application.service.js';
import { AssignSellerTagDto } from '../Dtos/AssignSellerTag.dto.js';
import { CreateSellerDto } from '../Dtos/CreateSeller.dto.js';
import { UpdateSellerDto } from '../Dtos/UpdateSeller.dto.js';
import { UpdateSellerStatusDto } from '../Dtos/UpdateSellerStatus.dto.js';
import { UpdateSellerVerificationDto } from '../Dtos/UpdateSellerVerification.dto.js';
import { SellerListQueryDto } from '../Dtos/SellerListQuery.dto.js';

interface AuthenticatedSellerUser {
  sub: string;
  role: UserRole;
}

@ApiTags('Enterprise Product - Sellers')
@Controller('sellers')
export class SellerController {
  constructor(private readonly sellerService: SellerApplicationService) {}

  @Get()
  @ApiOperation({ summary: 'Search public storefronts with filters, sorting, pagination and field selection' })
  listPublic(@Query() query: SellerListQueryDto) {
    const { createdFrom, createdTo, ...filters } = query;
    return this.sellerService.listPublic({
      ...filters,
      ...(createdFrom ? { createdFrom: new Date(createdFrom) } : {}),
      ...(createdTo ? { createdTo: new Date(createdTo) } : {}),
    });
  }

  @Get(':sellerIdOrSlug')
  getPublic(@Param('sellerIdOrSlug') sellerIdOrSlug: string) {
    return this.sellerService.getPublic(sellerIdOrSlug);
  }

  @Post()
  @ApiOperation({ summary: 'Create a storefront for the authenticated user' })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SELLER, UserRole.ADMIN, UserRole.DEVELOPER)
  create(@Body() input: CreateSellerDto, @GetUser() user: AuthenticatedSellerUser) {
    return this.sellerService.create(input, this.toActor(user));
  }

  @Get('owner/mine')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SELLER, UserRole.ADMIN, UserRole.DEVELOPER)
  listMine(
    @Query() query: SellerListQueryDto,
    @GetUser() user: AuthenticatedSellerUser,
  ) {
    const { createdFrom, createdTo, ...filters } = query;
    return this.sellerService.list(this.toActor(user), {
      ...filters,
      ...(createdFrom ? { createdFrom: new Date(createdFrom) } : {}),
      ...(createdTo ? { createdTo: new Date(createdTo) } : {}),
    });
  }

  @Get(':sellerId/manage')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SELLER, UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT)
  getManaged(@Param('sellerId') sellerId: string, @GetUser() user: AuthenticatedSellerUser) {
    return this.sellerService.get(sellerId, this.toActor(user));
  }

  @Patch(':sellerId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SELLER, UserRole.ADMIN, UserRole.DEVELOPER)
  update(
    @Param('sellerId') sellerId: string,
    @Body() input: UpdateSellerDto,
    @GetUser() user: AuthenticatedSellerUser,
  ) {
    return this.sellerService.update(sellerId, input, this.toActor(user));
  }

  @Patch(':sellerId/status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT)
  updateStatus(
    @Param('sellerId') sellerId: string,
    @Body() input: UpdateSellerStatusDto,
    @GetUser() user: AuthenticatedSellerUser,
  ) {
    return this.sellerService.status(sellerId, input.status, this.toActor(user));
  }

  @Post(':sellerId/tags')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
  assignTag(
    @Param('sellerId') sellerId: string,
    @Body() input: AssignSellerTagDto,
    @GetUser() user: AuthenticatedSellerUser,
  ) {
    return this.sellerService.assignTag(sellerId, input.key, input.label, this.toActor(user));
  }

  @Delete(':sellerId/tags/:tagKey')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER)
  removeTag(
    @Param('sellerId') sellerId: string,
    @Param('tagKey') tagKey: string,
    @GetUser() user: AuthenticatedSellerUser,
  ) {
    return this.sellerService.removeTag(sellerId, tagKey, this.toActor(user));
  }

  @Patch(':sellerId/verification')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.DEVELOPER, UserRole.BOT)
  updateVerification(
    @Param('sellerId') sellerId: string,
    @Body() input: UpdateSellerVerificationDto,
    @GetUser() user: AuthenticatedSellerUser,
  ) {
    return this.sellerService.verification(sellerId, input.status, this.toActor(user));
  }

  private toActor(user: AuthenticatedSellerUser): SellerActor {
    return { id: user.sub, role: user.role };
  }
}
