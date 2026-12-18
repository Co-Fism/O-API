import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import type { AddressTransactionContext, AddressUnitOfWorkPort } from '../../Application/Ports/AddressUnitOfWork.port.js';
import { createMongoAddressTransactionContext, revokeMongoAddressTransactionContext } from './MongoAddressTransactionContext.js';

@Injectable()
export class MongoAddressUnitOfWork implements AddressUnitOfWorkPort {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async execute<T>(work: (context: AddressTransactionContext) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result!: T;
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
      return result;
    } finally {
      await session.endSession();
    }
  }
}
