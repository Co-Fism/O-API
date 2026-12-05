import type { ClientSession, Connection } from 'mongoose';

export type InboxConsumerMode = 'LEGACY' | 'QUIESCED' | 'SHARED';
export interface InboxCutoverTransition {
  consumerName: string;
  expectedMode: InboxConsumerMode;
  expectedGeneration: number;
  nextMode: InboxConsumerMode;
  actor: string;
  reason: string;
  reconciliationEvidence: string;
}
type CutoverState = {
  consumerName: string; mode: InboxConsumerMode; generation: number; fence: number;
  updatedAt: Date; updatedBy: string; reason: string; reconciliationEvidence: string;
};
const STATE = 'shared_event_inbox_cutover_state';
const AUDIT = 'shared_event_inbox_cutover_audit';

export class InboxConsumerCutoverGate {
  private readonly states;
  private readonly audit;
  constructor(private readonly connection: Connection) {
    this.states = connection.collection<CutoverState>(STATE);
    this.audit = connection.collection(AUDIT);
  }
  async ensureIndexes(): Promise<void> {
    await this.states.createIndex({ consumerName: 1 }, { unique: true, name: 'uniq_shared_inbox_cutover_consumer' });
    await this.audit.createIndex({ consumerName: 1, generation: 1 }, { unique: true, name: 'uniq_shared_inbox_cutover_audit_generation' });
    await this.audit.createIndex({ changedAt: -1 }, { name: 'shared_inbox_cutover_audit_changed_at' });
  }
  async assertMode(session: ClientSession, consumerName: string, required: 'LEGACY' | 'SHARED'): Promise<void> {
    await this.states.updateOne(
      { consumerName }, 
      { $setOnInsert: { consumerName, mode: 'LEGACY', generation: 0, fence: 0,
        updatedAt: new Date(0), updatedBy: 'system', reason: 'safe compatibility default',
        reconciliationEvidence: 'not-migrated' } },
      { upsert: true },
    );
    const result = await this.states.updateOne(
      { consumerName, mode: required },
      { $inc: { fence: 1 } },
      { session },
    );
    if (result.matchedCount !== 1) {
      const current = await this.states.findOne({ consumerName }, { session, projection: { mode: 1 } });
      throw new Error('INBOX_CUTOVER_MODE_BLOCKED:' + (current?.mode ?? 'MISSING') + ':requires:' + required);
    }
  }
  async transition(input: InboxCutoverTransition): Promise<CutoverState> {
    const { consumerName, expectedMode, expectedGeneration, nextMode, actor, reason, reconciliationEvidence } = input;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(consumerName) ||
        !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 ||
        !actor.trim() || actor.length > 128 || !reason.trim() || reason.length > 512 ||
        !reconciliationEvidence.trim() || reconciliationEvidence.length > 512) {
      throw new TypeError('INBOX_CUTOVER_TRANSITION_INVALID');
    }
    const allowed = (expectedMode === 'LEGACY' && nextMode === 'QUIESCED') ||
      (expectedMode === 'QUIESCED' && (nextMode === 'SHARED' || nextMode === 'LEGACY')) ||
      (expectedMode === 'SHARED' && nextMode === 'QUIESCED');
    if (!allowed) throw new Error('INBOX_CUTOVER_TRANSITION_NOT_ALLOWED');
    let updated: CutoverState | null = null;
    await this.connection.transaction(async session => {
      await this.states.updateOne({ consumerName }, { $setOnInsert: {
        consumerName, mode: 'LEGACY', generation: 0, fence: 0, updatedAt: new Date(0),
        updatedBy: 'system', reason: 'safe compatibility default', reconciliationEvidence: 'not-migrated',
      } }, { upsert: true, session });
      const changedAt = new Date();
      const result = await this.states.findOneAndUpdate(
        { consumerName, mode: expectedMode, generation: expectedGeneration },
        { $set: { mode: nextMode, updatedAt: changedAt, updatedBy: actor, reason, reconciliationEvidence },
          $inc: { generation: 1, fence: 1 } },
        { session, returnDocument: 'after' },
      );
      updated = result;
      if (!updated) throw new Error('INBOX_CUTOVER_CAS_CONFLICT');
      await this.audit.insertOne({
        consumerName, generation: updated.generation, previousMode: expectedMode, mode: nextMode,
        actor, reason, reconciliationEvidence, changedAt,
      }, { session });
    });
    return updated!;
  }
  async getState(consumerName: string): Promise<CutoverState> {
    await this.states.updateOne({ consumerName }, { $setOnInsert: {
      consumerName, mode: 'LEGACY', generation: 0, fence: 0, updatedAt: new Date(0),
      updatedBy: 'system', reason: 'safe compatibility default', reconciliationEvidence: 'not-migrated',
    } }, { upsert: true });
    const state = await this.states.findOne({ consumerName });
    if (!state) throw new Error('INBOX_CUTOVER_STATE_UNAVAILABLE');
    return state;
  }
}
