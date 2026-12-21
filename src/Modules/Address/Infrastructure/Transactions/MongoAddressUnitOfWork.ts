import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import type { AddressTransactionContext, AddressUnitOfWorkPort } from '../../Application/Ports/AddressUnitOfWork.port.js';
import { AddressPersistenceUnavailableError } from '../../Application/Errors/AddressPersistence.errors.js';
import { createMongoAddressTransactionContext, revokeMongoAddressTransactionContext } from './MongoAddressTransactionContext.js';

const TRANSIENT_MONGO_ERROR_NAMES = new Set([
  'MongoServerSelectionError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoTopologyClosedError',
  'MongoNotConnectedError',
  'MongoPoolClearedError',
  'MongoServerClosedError',
  'MongoOperationTimeoutError',
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
]);

function isMongoInfrastructureUnavailable(error: unknown, seen = new Set<object>()): boolean {
  if (!error || typeof error !== 'object' || seen.has(error)) return false;
  seen.add(error);

  const candidate = error as {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    cause?: unknown;
  };
  const name = typeof candidate.name === 'string' ? candidate.name : '';
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  const code = typeof candidate.code === 'string' ? candidate.code : '';

  if (TRANSIENT_MONGO_ERROR_NAMES.has(name) || TRANSIENT_NETWORK_CODES.has(code)) return true;

  // Mongoose buffers operations while its underlying connection is unavailable.
  // This is a dependency outage, not an application/domain validation failure.
  if (name === 'MongooseError' &&
      /buffering timed out|connection (?:is )?(?:closed|not open)|topology (?:is )?closed|server selection timed out/i.test(message)) {
    return true;
  }

  return isMongoInfrastructureUnavailable(candidate.cause, seen);
}

@Injectable()
export class MongoAddressUnitOfWork implements AddressUnitOfWorkPort {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async execute<T>(work: (context: AddressTransactionContext) => Promise<T>): Promise<T> {
    let session: Awaited<ReturnType<Connection['startSession']>>;
    try {
      session = await this.connection.startSession();
    } catch (error) {
      if (isMongoInfrastructureUnavailable(error)) throw new AddressPersistenceUnavailableError();
      throw error;
    }

    let operationError: unknown;
    try {
      let result!: T;
      try {
        await session.withTransaction(
          async () => {
            const context = createMongoAddressTransactionContext(session);
            try {
              result = await work(context);
              return result;
            } finally {
              revokeMongoAddressTransactionContext(context);
            }
          },
          {
            readPreference: 'primary',
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
          },
        );
      } catch (error) {
        if (isMongoInfrastructureUnavailable(error)) {
          throw new AddressPersistenceUnavailableError();
        }
        throw error;
      }
      return result;
    } catch (error) {
      operationError = error;
      throw error;
    } finally {
      try {
        await session.endSession();
      } catch (error) {
        // Preserve the transaction's primary failure. If the operation itself
        // succeeded but session cleanup failed, surface a dependency failure.
        if (operationError === undefined) {
          if (isMongoInfrastructureUnavailable(error)) throw new AddressPersistenceUnavailableError();
          throw error;
        }
      }
    }
  }
}
