import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { GetUser } from '../../../../../Shared/Decorators/GetUser.decorator.js';
import { Roles } from '../../../../../Shared/Decorators/Roles.decorator.js';
import { JwtAuthGuard } from '../../../../../Shared/Guards/JwtAuth.guard.js';
import { RolesGuard } from '../../../../../Shared/Guards/Roles.guard.js';
import { UserRole } from '../../../../User/Domain/Enums/Role.enum.js';
import { SellerProductsApplicationService } from '../Services/SellerProducts.application.service.js';
import type { SellerActor } from '../Services/Seller.application.service.js';

interface AuthenticatedSellerProductsUser {
  sub: string;
  role: UserRole;
}

@ApiTags('Enterprise Product - Seller Products')
@Controller('sellers/:sellerId/products')
export class SellerProductsController {
  constructor(
    private readonly sellerProductsService: SellerProductsApplicationService,
  ) {}

  @Get()
  listPublic(
    @Param('sellerId') sellerId: string,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
  ) {
    const normalizedPage = Math.max(1, Number(page) || 1);
    const normalizedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    return this.sellerProductsService.listPublic(
      sellerId, normalizedPage, normalizedLimit,
    );
  }

  @Get('manage')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SELLER, UserRole.ADMIN, UserRole.DEVELOPER, UserRole.SUPPORT)
  listManaged(
    @Param('sellerId') sellerId: string,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
    @GetUser() user: AuthenticatedSellerProductsUser,
  ) {
    const normalizedPage = Math.max(1, Number(page) || 1);
    const normalizedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const actor: SellerActor = { id: user.sub, role: user.role };
    return this.sellerProductsService.list(
      sellerId, actor, normalizedPage, normalizedLimit,
    );
  }
}
