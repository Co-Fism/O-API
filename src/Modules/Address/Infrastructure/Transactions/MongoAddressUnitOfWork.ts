import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import type { AddressUnitOfWorkPort } from '../../Application/Ports/AddressUnitOfWork.port.js';

@Injectable()
export class MongoAddressUnitOfWork implements AddressUnitOfWorkPort {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async execute<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(
        () => work(session),
        {
          readPreference: 'primary',
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }
  }
}
