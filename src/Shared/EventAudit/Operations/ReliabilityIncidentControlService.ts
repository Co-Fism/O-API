import type { Connection } from 'mongoose';
import type {
  ReliabilityIncidentActionType,
  ReliabilityIncidentTransitionInput,
  ReliabilityIncidentTransitionResult,
  ReliabilityReadScope,
} from '../Persistence/ReliabilitySignalPersistencePort.js';
import { MongoReliabilitySignalStore } from '../Persistence/MongoReliabilitySignalStore.js';

export interface ReliabilityIncidentCommandAuthorizer {
  assertCanManageIncident(input: {
    actorId: string;
    incidentKey: string;
    scope: ReliabilityReadScope;
    action: ReliabilityIncidentActionType;
  }): Promise<void>;
}

export type ReliabilityIncidentCommand = Omit<ReliabilityIncidentTransitionInput, 'action'>;

/**
 * Internal control-plane service. The authenticated actor must come from the
 * host's trusted principal, and every command is authorized before mutation.
 * No HTTP controller or permissive default authorizer is provided here.
 */
export class ReliabilityIncidentControlService {
  constructor(
    private readonly connection: Connection,
    private readonly store: MongoReliabilitySignalStore,
    private readonly authorizer: ReliabilityIncidentCommandAuthorizer,
  ) {}

  acknowledge(command: ReliabilityIncidentCommand): Promise<ReliabilityIncidentTransitionResult> {
    return this.transition({ ...command, action: 'ACKNOWLEDGE' });
  }

  resolve(command: ReliabilityIncidentCommand): Promise<ReliabilityIncidentTransitionResult> {
    return this.transition({ ...command, action: 'RESOLVE' });
  }

  private async transition(
    input: ReliabilityIncidentTransitionInput,
  ): Promise<ReliabilityIncidentTransitionResult> {
    await this.authorizer.assertCanManageIncident({
      actorId: input.actorId,
      incidentKey: input.incidentKey,
      scope: input.scope,
      action: input.action,
    });
    const session = await this.connection.startSession();
    try {
      let result: ReliabilityIncidentTransitionResult | undefined;
      await session.withTransaction(async () => {
        result = await this.store.transitionIncident(input, session);
      });
      if (!result) throw new Error('SHARED_RELIABILITY_TRANSITION_RESULT_MISSING');
      return result;
    } finally {
      await session.endSession();
    }
  }
}
