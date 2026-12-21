import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../../Shared/Guards/JwtAuth.guard.js';
import { GetUser } from '../../../../Shared/Decorators/GetUser.decorator.js';
import { AddressAggregateApplicationService } from '../Services/AddressAggregateApplication.service.js';
import { CreateAddressAggregateDto } from '../Dtos/CreateAddressAggregate.dto.js';
import { UpdateAddressAggregateDto } from '../Dtos/UpdateAddressAggregate.dto.js';
import { AddressVersionDto } from '../Dtos/AddressVersion.dto.js';

type RequestContext = {
  id?: string;
  traceId?: string;
};

type HeaderResponse = { setHeader(name: string, value: string): void };

@ApiTags('Address v2')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('addresses/v2')
export class AddressAggregateController {
  constructor(
    @Inject(AddressAggregateApplicationService)
    private readonly addresses: AddressAggregateApplicationService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Create a saved delivery address for the authenticated account' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Client-generated UUID; reuse the same value when retrying an uncertain create result.' })
  async create(
    @GetUser('sub') ownerUserId: string,
    @Body() dto: CreateAddressAggregateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: RequestContext,
    @Res({ passthrough: true }) response: HeaderResponse,
  ) {
    if (typeof idempotencyKey !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      throw new BadRequestException({
        code: 'ADDRESS_IDEMPOTENCY_KEY_REQUIRED',
        message: 'A valid UUID Idempotency-Key header is required for address creation.',
      });
    }
    const result = await this.addresses.create(ownerUserId, dto, this.context(ownerUserId, request, idempotencyKey));
    response.setHeader('ETag', this.etag(result.version));
    return result;
  }

  @Get()
  @ApiOperation({ summary: 'List the authenticated account addresses using cursor pagination' })
  @ApiQuery({ name: 'limit', required: false, type: Number, minimum: 1, maximum: 100 })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  async list(
    @GetUser('sub') ownerUserId: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    let parsedLimit: number | undefined;
    if (limit !== undefined) {
      if (!/^[0-9]{1,3}$/.test(limit)) throw new BadRequestException('limit must be an integer between 1 and 100.');
      parsedLimit = Number(limit);
      if (parsedLimit < 1 || parsedLimit > 100) {
        throw new BadRequestException('limit must be an integer between 1 and 100.');
      }
    }
    return this.addresses.list(ownerUserId, {
      ...(parsedLimit !== undefined ? { limit: parsedLimit } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });
  }

  @Get('default')
  @ApiOperation({ summary: 'Get the authenticated account default address' })
  async getDefault(
    @GetUser('sub') ownerUserId: string,
    @Res({ passthrough: true }) response: HeaderResponse,
  ) {
    const result = await this.addresses.getDefault(ownerUserId);
    response.setHeader('ETag', this.etag(result.version));
    return result;
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one active address owned by the authenticated account' })
  async get(
    @GetUser('sub') ownerUserId: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: HeaderResponse,
  ) {
    const result = await this.addresses.get(ownerUserId, id);
    response.setHeader('ETag', this.etag(result.version));
    return result;
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update address fields using optimistic version checking' })
  async update(
    @GetUser('sub') ownerUserId: string,
    @Param('id') id: string,
    @Body() dto: UpdateAddressAggregateDto,
    @Req() request: RequestContext,
    @Res({ passthrough: true }) response: HeaderResponse,
  ) {
    const result = await this.addresses.update(ownerUserId, id, dto, this.context(ownerUserId, request));
    response.setHeader('ETag', this.etag(result.version));
    return result;
  }

  @Post(':id/default')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Atomically set an address as the account default' })
  async setDefault(
    @GetUser('sub') ownerUserId: string,
    @Param('id') id: string,
    @Body() dto: AddressVersionDto,
    @Req() request: RequestContext,
    @Res({ passthrough: true }) response: HeaderResponse,
  ) {
    const result = await this.addresses.setDefault(
      ownerUserId,
      id,
      dto.expectedVersion,
      this.context(ownerUserId, request),
    );
    response.setHeader('ETag', this.etag(result.version));
    return result;
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Soft-delete an address; if it was default, promote the newest remaining address atomically' })
  @ApiQuery({ name: 'expectedVersion', required: true, type: Number, minimum: 1 })
  async delete(
    @GetUser('sub') ownerUserId: string,
    @Param('id') id: string,
    @Query('expectedVersion') expectedVersionRaw: string,
    @Req() request: RequestContext,
  ) {
    if (!/^[1-9][0-9]{0,8}$/.test(expectedVersionRaw)) {
      throw new BadRequestException('expectedVersion must be a positive integer.');
    }
    return this.addresses.delete(
      ownerUserId,
      id,
      Number(expectedVersionRaw),
      this.context(ownerUserId, request),
    );
  }

  private context(actorId: string, request: RequestContext, idempotencyKey?: string) {
    return {
      operationId: randomUUID(),
      correlationId: request.traceId ?? request.id ?? randomUUID(),
      actorId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };
  }

  private etag(version: number): string {
    return `"${version}"`;
  }
}
