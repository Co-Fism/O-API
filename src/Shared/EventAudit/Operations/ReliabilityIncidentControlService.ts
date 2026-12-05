import type { Connection } from 'mongoose';
import type {
  ReliabilityIncidentActionType,
  ReliabilityIncidentTransitionInput,
  ReliabilityIncidentTransitionResult,
  ReliabilityReadScope,
} from '../Persistence/ReliabilitySignalPersistencePort.js';
import { MongoReliabilitySignalStore } from '../Persistence/MongoReliabilitySignalStore.js';

export interface ReliabilityIncidentCommandAuthorizer {
  authorizeAndResolveActor(input: {
    principal: unknown;
    incidentKey: string;
    scope: ReliabilityReadScope;
    action: ReliabilityIncidentActionType;
  }): Promise<{ actorId: string }>;
}

/** principal is an opaque host authentication context, never a body-supplied actor identifier. */
export type ReliabilityIncidentCommand = Omit<ReliabilityIncidentTransitionInput, 'action' | 'actorId'> & {
  principal: unknown;
};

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
    input: ReliabilityIncidentCommand & { action: ReliabilityIncidentActionType },
  ): Promise<ReliabilityIncidentTransitionResult> {
    const authorization = await this.authorizer.authorizeAndResolveActor({
      principal: input.principal,
      incidentKey: input.incidentKey,
      scope: input.scope,
      action: input.action,
    });
    if (!authorization || !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(authorization.actorId)) {
      throw new Error('RELIABILITY_INCIDENT_ACTOR_NOT_AUTHENTICATED');
    }
    const { principal: _principal, ...command } = input;
    const transition = { ...command, actorId: authorization.actorId };
    const session = await this.connection.startSession();
    try {
      let result: ReliabilityIncidentTransitionResult | undefined;
      await session.withTransaction(async () => {
        result = await this.store.transitionIncident(transition, session);
      });
      if (!result) throw new Error('SHARED_RELIABILITY_TRANSITION_RESULT_MISSING');
      return result;
    } finally {
      await session.endSession();
    }
  }
}
