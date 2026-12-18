import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import type { AddressTransactionContext, AddressUnitOfWorkPort } from '../../Application/Ports/AddressUnitOfWork.port.js';
import { createMongoAddressTransactionContext } from './MongoAddressTransactionContext.js';

@Injectable()
export class MongoAddressUnitOfWork implements AddressUnitOfWorkPort {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async execute<T>(work: (context: AddressTransactionContext) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result!: T;
      await session.withTransaction(
        async () => {
          result = await work(createMongoAddressTransactionContext(session));
          return result;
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
