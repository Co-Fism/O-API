import type { MongoAuditCheckpointOutbox, AuditCheckpointClaim } from '../Persistence/MongoAuditCheckpointOutbox.js';
import type { AuditCheckpointInput, AuditCheckpointPublishResult } from '../Persistence/AwsS3ImmutableAuditCheckpointStore.js';

export interface AuditCheckpointPublisher {
  /** Must be idempotent for streamId + sequence; the S3 adapter enforces this with conditional writes. */
  publish(checkpoint: AuditCheckpointInput): Promise<AuditCheckpointPublishResult>;
}
export type AuditCheckpointFailureDisposition = 'RETRY' | 'DEAD';
export interface AuditCheckpointDeliveryFailure {
  checkpointId: string;
  errorCode: string;
  attempt: number;
  disposition: AuditCheckpointFailureDisposition;
}
export interface AuditCheckpointDeliveryWorkerOptions {
  workerId: string;
  batchSize?: number;
  baseRetryMs?: number;
  maxRetryMs?: number;
  random?: () => number;
  idlePollDelayMs?: number;
  runtimeErrorBaseBackoffMs?: number;
  runtimeErrorMaxBackoffMs?: number;
  onFailure?: (input: AuditCheckpointDeliveryFailure) => void;
}

function errorFacts(error: unknown): { code: string; kind: string | null; status: number | null; name: string | null } {
  const value = error && typeof error === 'object' ? error as {
    code?: unknown; Code?: unknown; name?: unknown; kind?: unknown;
    httpStatusCode?: unknown; $metadata?: { httpStatusCode?: unknown };
    message?: unknown;
  } : {};
  const candidate = typeof value.code === 'string' ? value.code :
    typeof value.Code === 'string' ? value.Code :
    typeof value.message === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(value.message) ? value.message :
    typeof value.name === 'string' && value.name !== 'Error' ? value.name : '';
  const code = candidate.toUpperCase();
  const kind = typeof value.kind === 'string' ? value.kind.toUpperCase() : null;
  const statusValue = typeof value.httpStatusCode === 'number' ? value.httpStatusCode : value.$metadata?.httpStatusCode;
  const status = typeof statusValue === 'number' && Number.isInteger(statusValue) ? statusValue : null;
  const name = typeof value.name === 'string' ? value.name : null;
  return { code, kind, status, name };
}

/**
 * EventAudit deliberately consumes the AWS error contract structurally instead
 * of importing the AWS module. This keeps the independent module boundary intact.
 *
 * Missing buckets are retryable because infrastructure provisioning may be in
 * progress. Other NOT_FOUND responses and authorization/validation failures are
 * terminal: retrying an unchanged request cannot repair them. Unknown failures
 * remain bounded by the Outbox maxAttempts policy.
 */
export function classifyAuditCheckpointFailure(error: unknown): AuditCheckpointFailureDisposition {
  const { code, kind, status, name } = errorFacts(error);
  if (kind === 'ACCESS_DENIED' || kind === 'INVALID_REQUEST') return 'DEAD';
  if (kind === 'CONFLICT') return code === 'AWS_S3_CONDITIONAL_WRITE_CONFLICT' || code === 'AUDIT_CHECKPOINT_IMMUTABLE_KEY_CONFLICT' ? 'DEAD' : 'RETRY';
  if (kind === 'NOT_FOUND') return code === 'NOSUCHBUCKET' ? 'RETRY' : 'DEAD';
  if (kind === 'THROTTLED' || kind === 'TRANSIENT') return 'RETRY';

  if (status === 401 || status === 403 || status === 400 || status === 404) {
    return status === 404 && code === 'NOSUCHBUCKET' ? 'RETRY' : 'DEAD';
  }
  if (status === 408 || status === 429 || (status !== null && status >= 500)) return 'RETRY';

  if (name === 'TypeError' || name === 'RangeError' ||
      /^(AWS_S3_(?:CHECKSUM|OBJECT_KEY_INVALID|BUCKET_INVALID|PUT_OBJECT_INPUT_INVALID)|AUDIT_CHECKPOINT_(?:INPUT_INVALID|SIGNATURE_INVALID|IMMUTABLE_KEY_CONFLICT|IDENTITY_CONFLICT|RETENTION_DATE_INVALID)|AWS_S3_AUDIT_(?:BUCKET_NOT_IMMUTABLE|CHECKPOINT_VERSION_ID_MISSING|CHECKPOINT_CONFIGURATION_INVALID))$/.test(code)) {
    return 'DEAD';
  }
  if (/^(ACCESSDENIED|ACCESSDENIEDEXCEPTION|INVALIDREQUEST|VALIDATIONEXCEPTION|NOSUCHKEY|RESOURCE_NOT_FOUND_EXCEPTION)$/.test(code)) {
    return 'DEAD';
  }
  if (/^(THROTTL|TOOMANYREQUESTS|SLOWDOWN|REQUESTTIMEOUT|TIMEOUTERROR|NETWORKINGERROR|ECONNRESET|ECONNREFUSED|SERVICEUNAVAILABLE)$/.test(code) ||
      /(?:INTERNALERROR|SERVICEUNAVAILABLE|TIMEOUT|NETWORK|THROTTL)/.test(code)) return 'RETRY';

  // Unknown errors are not silently discarded; Outbox maxAttempts bounds them.
  return 'RETRY';
}

function safeErrorCode(error: unknown): string {
  const facts = errorFacts(error);
  return /^[A-Z0-9_.-]{1,100}$/.test(facts.code) ? facts.code : 'AUDIT_CHECKPOINT_PUBLISH_FAILED';
}
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = (): void => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
    timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

/** Bounded at-least-once S3 delivery loop with lease/fencing and capped full-jitter retry. */
export class AuditCheckpointDeliveryWorker {
  private running = false;
  private readonly batchSize: number;
  private readonly baseRetryMs: number;
  private readonly maxRetryMs: number;
  private readonly random: () => number;
  private readonly idlePollDelayMs: number;
  private readonly runtimeErrorBaseBackoffMs: number;
  private readonly runtimeErrorMaxBackoffMs: number;

  constructor(
    private readonly outbox: MongoAuditCheckpointOutbox,
    private readonly publisher: AuditCheckpointPublisher,
    private readonly options: AuditCheckpointDeliveryWorkerOptions,
  ) {
    this.batchSize = options.batchSize ?? 10;
    this.baseRetryMs = options.baseRetryMs ?? 500;
    this.maxRetryMs = options.maxRetryMs ?? 60_000;
    this.random = options.random ?? Math.random;
    this.idlePollDelayMs = options.idlePollDelayMs ?? 500;
    this.runtimeErrorBaseBackoffMs = options.runtimeErrorBaseBackoffMs ?? 1_000;
    this.runtimeErrorMaxBackoffMs = options.runtimeErrorMaxBackoffMs ?? 30_000;
    const sample = this.random();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(options.workerId) ||
        !Number.isSafeInteger(this.batchSize) || this.batchSize < 1 || this.batchSize > 100 ||
        !Number.isSafeInteger(this.baseRetryMs) || this.baseRetryMs < 25 ||
        !Number.isSafeInteger(this.maxRetryMs) || this.maxRetryMs < this.baseRetryMs || this.maxRetryMs > 300_000 ||
        !Number.isSafeInteger(this.idlePollDelayMs) || this.idlePollDelayMs < 25 || this.idlePollDelayMs > 30_000 ||
        !Number.isSafeInteger(this.runtimeErrorBaseBackoffMs) || this.runtimeErrorBaseBackoffMs < 25 ||
        !Number.isSafeInteger(this.runtimeErrorMaxBackoffMs) || this.runtimeErrorMaxBackoffMs < this.runtimeErrorBaseBackoffMs ||
        this.runtimeErrorMaxBackoffMs > 120_000 || !Number.isFinite(sample) || sample < 0 || sample >= 1) {
      throw new TypeError('AUDIT_CHECKPOINT_WORKER_OPTIONS_INVALID');
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    if (!(signal instanceof AbortSignal)) throw new TypeError('A valid AbortSignal is required.');
    if (this.running) throw new Error('AUDIT_CHECKPOINT_WORKER_ALREADY_RUNNING');
    this.running = true;
    let failures = 0;
    try {
      while (!signal.aborted) {
        try {
          const result = await this.pollOnce();
          failures = 0;
          if (result.claimed === 0) await abortableDelay(this.idlePollDelayMs, signal);
        } catch (error) {
          failures = Math.min(failures + 1, 20);
          try { this.options.onFailure?.({ checkpointId: 'OUTBOX_RUNTIME', errorCode: safeErrorCode(error), attempt: failures, disposition: 'RETRY' }); } catch { /* diagnostics are isolated */ }
          const ceiling = Math.min(this.runtimeErrorMaxBackoffMs, this.runtimeErrorBaseBackoffMs * (2 ** Math.min(failures - 1, 20)));
          await abortableDelay(Math.max(25, Math.floor(this.random() * ceiling)), signal);
        }
      }
    } finally { this.running = false; }
  }

  async pollOnce(): Promise<{ claimed: number; published: number; retried: number; dead: number; stale: number }> {
    const result = { claimed: 0, published: 0, retried: 0, dead: 0, stale: 0 };
    for (let index = 0; index < this.batchSize; index += 1) {
      const claim: AuditCheckpointClaim | null = await this.outbox.claimNext(this.options.workerId);
      if (!claim) break;
      result.claimed += 1;
      try {
        const published = await this.publisher.publish(claim);
        if (await this.outbox.markPublished(claim, published)) result.published += 1;
        else result.stale += 1;
      } catch (error) {
        const errorCode = safeErrorCode(error);
        const disposition = classifyAuditCheckpointFailure(error);
        try { this.options.onFailure?.({ checkpointId: claim.checkpointId, errorCode, attempt: claim.attempts, disposition }); } catch { /* diagnostics are isolated */ }
        const ceiling = Math.min(this.maxRetryMs, this.baseRetryMs * (2 ** Math.min(claim.attempts - 1, 20)));
        const delay = disposition === 'DEAD' ? new Date() :
          new Date(Date.now() + Math.max(25, Math.floor(this.random() * ceiling)));
        const outcome = await this.outbox.markFailed(claim, errorCode, delay, disposition === 'DEAD');
        if (outcome === 'RETRY') result.retried += 1;
        else if (outcome === 'DEAD') result.dead += 1;
        else result.stale += 1;
      }
    }
    return result;
  }
}
