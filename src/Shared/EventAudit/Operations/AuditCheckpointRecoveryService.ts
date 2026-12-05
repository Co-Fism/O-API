import { randomUUID } from 'node:crypto';
import type { Connection } from 'mongoose';
import { createAuditRecord } from '../Contracts/AuditRecord.js';
import { createAuditStreamId } from '../Contracts/AuditStreamIdentity.js';
import { MongoAppendOnlyAuditStore } from '../Persistence/MongoAppendOnlyAuditStore.js';
import { MongoAuditCheckpointOutbox } from '../Persistence/MongoAuditCheckpointOutbox.js';

export interface AuditCheckpointRecoveryAuthorizer {
  authorizeAndResolveActor(input: {
    principal: unknown;
    action: 'REPLAY_AUDIT_CHECKPOINT';
    checkpointId: string;
    expectedErrorCode: string;
    expectedAttempts: number;
    reasonCode: string;
  }): Promise<{ actorId: string }>;
}

export interface AuditCheckpointReplayCommand {
  principal: unknown;
  checkpointId: string;
  expectedErrorCode: string;
  expectedAttempts: number;
  reasonCode: string;
  occurredAt?: Date;
}

/**
 * Privileged control-plane operation for recovering a terminal checkpoint.
 * Authorization, the global append-only audit fact, and the Outbox transition
 * share one Mongo transaction. No HTTP endpoint or permissive authorizer is
 * supplied by this module.
 */
export class AuditCheckpointRecoveryService {
  constructor(
    private readonly connection: Connection,
    private readonly outbox: MongoAuditCheckpointOutbox,
    private readonly auditStore: MongoAppendOnlyAuditStore,
    private readonly authorizer: AuditCheckpointRecoveryAuthorizer,
  ) {}

  async replay(command: AuditCheckpointReplayCommand): Promise<{
    checkpointId: string;
    replayCount: number;
    auditId: string;
  }> {
    if (!/^[a-f0-9]{64}$/.test(command.checkpointId) ||
        !/^[A-Z0-9_.-]{1,100}$/.test(command.expectedErrorCode) ||
        !Number.isSafeInteger(command.expectedAttempts) || command.expectedAttempts < 1 || command.expectedAttempts > 100 ||
        !/^[A-Z][A-Z0-9_]{2,63}$/.test(command.reasonCode) ||
        (command.occurredAt !== undefined &&
          (!(command.occurredAt instanceof Date) || !Number.isFinite(command.occurredAt.getTime())))) {
      throw new TypeError('AUDIT_CHECKPOINT_REPLAY_COMMAND_INVALID');
    }

    const authorization = await this.authorizer.authorizeAndResolveActor({
      principal: command.principal,
      action: 'REPLAY_AUDIT_CHECKPOINT',
      checkpointId: command.checkpointId,
      expectedErrorCode: command.expectedErrorCode,
      expectedAttempts: command.expectedAttempts,
      reasonCode: command.reasonCode,
    });
    if (!authorization || !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(authorization.actorId)) {
      throw new Error('AUDIT_CHECKPOINT_REPLAY_ACTOR_INVALID');
    }

    const occurredAt = command.occurredAt ?? new Date();
    const auditRecord = createAuditRecord({
      operationId: randomUUID(),
      correlationId: 'audit-checkpoint-replay-' + randomUUID(),
      module: 'SharedEventAudit',
      action: 'audit.checkpoint.replay',
      evidenceType: 'COMMITTED',
      outcome: 'SUCCEEDED',
      actorId: authorization.actorId,
      occurredAt,
      details: {
        checkpointId: command.checkpointId,
        previousErrorCode: command.expectedErrorCode,
        previousAttempts: command.expectedAttempts,
        reasonCode: command.reasonCode,
      },
    });

    const session = await this.connection.startSession();
    try {
      let replayCount: number | undefined;
      await session.withTransaction(async () => {
        await this.auditStore.append(auditRecord, createAuditStreamId(auditRecord), session);
        const replayed = await this.outbox.replayDead({
          checkpointId: command.checkpointId,
          expectedErrorCode: command.expectedErrorCode,
          expectedAttempts: command.expectedAttempts,
          now: occurredAt,
        }, session);
        replayCount = replayed.replayCount;
      });
      if (replayCount === undefined) throw new Error('AUDIT_CHECKPOINT_REPLAY_RESULT_MISSING');
      return { checkpointId: command.checkpointId, replayCount, auditId: auditRecord.auditId };
    } finally {
      await session.endSession();
    }
  }
}
