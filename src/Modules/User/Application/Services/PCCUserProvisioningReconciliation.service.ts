import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { IUserRepository } from '../../Domain/Repositories/User.repository.interface.js';
import { UserId } from '../../Domain/ValueObjects/UserId.vo.js';
import { UserRole } from '../../Domain/Enums/Role.enum.js';
import { PCCUsersService } from '../../../PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.js';
import { toAccountControlStatus } from '../Mappers/UserAccountControlStatus.mapper.js';

/**
 * Durable cross-module provisioning saga.
 *
 * The User document is the source-side outbox: identity creation and the PENDING
 * marker are written by the same Mongo operation. A lease makes retries safe
 * across multiple API replicas; PCC registration itself is idempotent.
 */
@Injectable()
export class PCCUserProvisioningReconciliationService {
  private readonly logger = new Logger(PCCUserProvisioningReconciliationService.name);
  private running = false;

  constructor(
    @Inject('IUserRepository') private readonly users: IUserRepository,
    private readonly pccUsers: PCCUsersService,
  ) {}

  @Interval(5000)
  async onInterval(): Promise<void> {
    try {
      await this.runBatch();
    } catch {
      // The durable lease expires and makes the batch retryable after infrastructure recovery.
      this.logger.error('PCC user provisioning reconciliation batch could not complete.');
    }
  }

  /** Public for deterministic integration tests and controlled operations. */
  async runBatch(batchSize = 20): Promise<number> {
    if (this.running) return 0;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
      throw new Error('PCC provisioning reconciliation batch size must be between 1 and 100.');
    }

    this.running = true;
    let processed = 0;
    try {
      for (let index = 0; index < batchSize; index += 1) {
        const leaseId = randomUUID();
        const now = new Date();
        const candidate = await this.users.claimNextPccProvisioning(
          leaseId,
          new Date(now.getTime() + 60_000),
        );
        if (!candidate) break;

        try {
          const user = await this.users.findById(UserId.createFromPlain(candidate.userId));
          if (!user) throw new Error('Pending new identity disappeared before PCC provisioning completed.');
          const initialRole = user.getRole().getValue();
          if (initialRole !== UserRole.USER && initialRole !== UserRole.CUSTOMER) {
            throw new Error('Pending new identity has an unsupported initial Role for PCC provisioning.');
          }
          await this.pccUsers.registerNewUser(
            candidate.userId,
            toAccountControlStatus(candidate.status),
            initialRole,
          );
          // If this lease expired and another worker reclaimed it, do not
          // overwrite the newer worker's state. Its idempotent PCC command is safe.
          await this.users.markPccProvisioningReady(candidate.userId, leaseId);
          processed += 1;
        } catch (error) {
          const attempts = Math.max(1, candidate.attempts);
          const delayMs = Math.min(1000 * (2 ** Math.min(attempts, 10)), 15 * 60 * 1000);
          const code = this.safeErrorCode(error);
          await this.users.markPccProvisioningRetry(
            candidate.userId,
            leaseId,
            new Date(Date.now() + delayMs),
            code,
          );
          // Never log identity data, credentials, or raw exception messages.
          this.logger.warn(`PCC user provisioning attempt deferred (${code}).`);
        }
      }
      return processed;
    } finally {
      this.running = false;
    }
  }

  private safeErrorCode(error: unknown): string {
    if (error && typeof error === 'object' && 'code' in error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && /^[A-Z0-9_]{1,100}$/.test(code)) return code;
    }
    return 'PCC_PROVISIONING_FAILED';
  }
}
