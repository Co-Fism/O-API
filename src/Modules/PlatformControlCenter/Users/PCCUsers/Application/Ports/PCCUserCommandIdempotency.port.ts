export interface PCCUserCommandContext {
  commandName: string;
  idempotencyKey: string;
  requestFingerprint: string;
}

export interface PCCUserCommandReceipt {
  requestFingerprint: string;
  result: Record<string, unknown>;
}

export interface PCCUserCommandIdempotencyRepository {
  find(context: PCCUserCommandContext): Promise<PCCUserCommandReceipt | null>;
}

export const PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY = Symbol('PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY');

export interface PCCUserCommandCommitResult {
  replayed: boolean;
  result: Record<string, unknown>;
}
