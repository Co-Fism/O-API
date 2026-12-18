import type { ClientSession } from 'mongoose';

/**
 * Owns one MongoDB transaction. The callback can be retried by the MongoDB
 * driver, so all reads and domain mutations must happen inside the callback;
 * network calls and other non-transactional side effects are forbidden there.
 */
export interface AddressUnitOfWorkPort {
  execute<T>(work: (session: ClientSession) => Promise<T>): Promise<T>;
}
