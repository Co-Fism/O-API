import { UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PCCUserStatusHistoryRecord, PCCUserStatusHistoryRepository } from '../Ports/PCCUserStatusHistory.port.js';

/** Read-only, bounded history query backed by the append-only PCCUsers event stream. */
export class GetUserAccountControlStatusHistoryUseCase {
  constructor(private readonly history: PCCUserStatusHistoryRepository) {}

  execute(input: { userId: string; beforeVersion?: number; limit?: number }): Promise<readonly PCCUserStatusHistoryRecord[]> {
    const userId = UserId.create(input.userId).getValue();
    const limit = input.limit ?? 25;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('PCCUsers status history limit must be between 1 and 100.');
    }
    if (input.beforeVersion !== undefined && (!Number.isInteger(input.beforeVersion) || input.beforeVersion < 1)) {
      throw new Error('PCCUsers status history cursor must be a positive aggregate version.');
    }
    return this.history.listByUserId(userId, {
      ...(input.beforeVersion === undefined ? {} : { beforeVersion: input.beforeVersion }),
      limit,
    });
  }
}
