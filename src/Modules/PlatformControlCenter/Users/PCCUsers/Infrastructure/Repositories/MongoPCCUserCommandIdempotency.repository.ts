import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  PCCUserCommandContext,
  PCCUserCommandIdempotencyRepository,
  PCCUserCommandReceipt,
} from '../../Application/Ports/PCCUserCommandIdempotency.port.js';
import {
  PCCUserCommandIdempotencySchema,
  PCCUserCommandIdempotencyDocument,
} from '../Schemas/PCCUserCommandIdempotency.schema.js';

@Injectable()
export class MongoPCCUserCommandIdempotencyRepository implements PCCUserCommandIdempotencyRepository {
  constructor(
    @InjectModel(PCCUserCommandIdempotencySchema.name)
    private readonly model: Model<PCCUserCommandIdempotencyDocument>,
  ) {}

  async find(context: PCCUserCommandContext): Promise<PCCUserCommandReceipt | null> {
    const receipt = await this.model.findOne({
      commandName: context.commandName,
      idempotencyKey: context.idempotencyKey,
      expiresAt: { $gt: new Date() },
    }).lean().exec();
    if (!receipt) return null;
    if (receipt.requestFingerprint !== context.requestFingerprint) {
      const error = new Error('Idempotency key was already used with a different PCCUsers command request.');
      Object.assign(error, { code: 'PCC_USERS_IDEMPOTENCY_CONFLICT' });
      throw error;
    }
    return {
      requestFingerprint: receipt.requestFingerprint,
      result: receipt.result as Record<string, unknown>,
    };
  }
}
