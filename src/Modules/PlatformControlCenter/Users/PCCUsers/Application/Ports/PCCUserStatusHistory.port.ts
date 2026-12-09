export interface PCCUserStatusHistoryRecord {
  eventId: string;
  aggregateVersion: number;
  actorId: string;
  previousStatus: string;
  currentStatus: string;
  reason: string;
  occurredAt: Date;
}

export interface PCCUserStatusHistoryRepository {
  listByUserId(userId: string, options: { beforeVersion?: number; limit: number }): Promise<readonly PCCUserStatusHistoryRecord[]>;
}

export const PCC_USER_STATUS_HISTORY_REPOSITORY = Symbol('PCC_USER_STATUS_HISTORY_REPOSITORY');
