import { createHash } from 'node:crypto';
import type { Connection } from 'mongoose';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { createReliabilitySignal, type CreateReliabilitySignalInput, type ReliabilitySignal } from '../Contracts/ReliabilitySignal.js';
import { MongoReliabilitySignalStore } from './MongoReliabilitySignalStore.js';

/**
 * Persists one operational fact before its caller acknowledges or discards
 * the source evidence. occurrenceKey must be stable across retries.
 */
@Injectable()
export class MongoReliabilitySignalRecorder {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly store: MongoReliabilitySignalStore,
  ) {}

  async record(input: Omit<CreateReliabilitySignalInput, 'signalId'>, occurrenceKey: string): Promise<ReliabilitySignal> {
    if (!occurrenceKey || occurrenceKey.length > 512) {
      throw new TypeError('RELIABILITY_OCCURRENCE_KEY_INVALID');
    }
    const digest = createHash('sha256')
      .update(input.source + '\\u001f' + occurrenceKey, 'utf8')
      .digest();
    const bytes = Buffer.from(digest.subarray(0, 16));
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    const signalId = hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' +
      hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
    const signal = createReliabilitySignal({ ...input, signalId });
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.store.append(signal, session);
      });
      return signal;
    } finally {
      await session.endSession();
    }
  }
}
