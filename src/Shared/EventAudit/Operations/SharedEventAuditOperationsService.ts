import { Inject, Injectable, Optional } from '@nestjs/common';
import { MongoAuditCheckpointOutbox } from '../Persistence/MongoAuditCheckpointOutbox.js';
import { MongoReliabilityAlertOutbox } from '../Persistence/MongoReliabilityAlertOutbox.js';
import { SharedEventInboxWorkerRuntime } from '../Inbox/SharedEventInboxWorkerRuntime.js';

/** Read-only Shared Event/Audit control-plane snapshot. */
@Injectable()
export class SharedEventAuditOperationsService {
  constructor(
    @Inject(MongoReliabilityAlertOutbox) private readonly alerts: MongoReliabilityAlertOutbox,
    @Optional() @Inject(SharedEventInboxWorkerRuntime)
    private readonly workers?: SharedEventInboxWorkerRuntime,
    @Optional() @Inject(MongoAuditCheckpointOutbox)
    private readonly checkpoints?: MongoAuditCheckpointOutbox,
  ) {}

  async getStatus() {
    const [reliabilityAlerts, auditCheckpoints] = await Promise.all([
      this.alerts.getOperationalStatus(),
      this.checkpoints?.getOperationalStatus() ?? Promise.resolve(null),
    ]);
    const inboxWorkers = this.workers?.getStatus() ?? [];
    const workersHealthy = inboxWorkers.every(worker => worker.state === 'RUNNING' || worker.state === 'REGISTERED');
    const health = reliabilityAlerts.capacityConsistent && reliabilityAlerts.counts.DEAD === 0 &&
      (!auditCheckpoints || (auditCheckpoints.capacityConsistent && auditCheckpoints.counts.DEAD === 0)) &&
      workersHealthy ? 'HEALTHY' : 'DEGRADED';
    return Object.freeze({ generatedAt: new Date().toISOString(), health, reliabilityAlerts, auditCheckpoints, inboxWorkers });
  }
}
