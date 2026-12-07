import { AccessPolicy, AccessPolicyRule } from '../../Domain/Entities/PCCUsers.entities.js';
import { PCCUserAccessPolicyCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PermissionCatalogValidator } from '../../Domain/Services/PCCUsers.domain-services.js';
import { ActorContext, PermissionCode } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';

export class CreateAccessPolicyUseCase {
  constructor(
    private readonly policies: PCCUserAccessPolicyCommandRepository,
    private readonly catalog: PermissionCatalogValidator,
    private readonly idempotency: PCCUserCommandIdempotencyRepository,
  ) {}

  async execute(input: {
    id?: string;
    name: string;
    priority: number;
    rules: readonly AccessPolicyRule[];
    createdBy: string;
    actor: ActorContext;
    idempotencyKey: string;
  }): Promise<AccessPolicy> {
    const fingerprintRules = input.rules.map(rule => ({
      ...(rule.subjectRoles ? { subjectRoles: [...rule.subjectRoles].sort() } : {}),
      ...(rule.subjectUserIds ? { subjectUserIds: [...rule.subjectUserIds].sort() } : {}),
      permissionCodes: [...rule.permissionCodes].map(code => PermissionCode.create(code).getValue()).sort(),
      resource: rule.resource,
      effect: rule.effect,
      scopes: rule.scopes.map(scope => ({ type: scope.type, resource: scope.resource, resourceId: scope.resourceId }))
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      ...(rule.conditions ? { conditions: rule.conditions } : {}),
    }));
    const context = createPCCUserCommandContext('PCC_ACCESS_POLICY_CREATE', input.idempotencyKey, {
      id: input.id ?? null,
      name: input.name,
      priority: input.priority,
      rules: fingerprintRules,
      createdBy: input.createdBy,
      actorId: input.actor.actorId.getValue(),
      authority: input.actor.authority.toSnapshot(),
    });

    const existing = await this.idempotency.find(context);
    if (existing) return this.restoreResult(existing.result);

    for (const rule of input.rules) for (const rawCode of rule.permissionCodes) {
      const code = PermissionCode.create(rawCode);
      if (rule.effect === 'ALLOW') await this.catalog.assertAssignable(code);
      else await this.catalog.assertKnown(code);
    }

    const policy = AccessPolicy.create({
      ...(input.id ? { id: input.id } : {}),
      name: input.name,
      priority: input.priority,
      rules: input.rules,
      createdBy: input.createdBy,
    }, input.actor);
    const committed = await this.policies.saveIdempotent(policy, 0, context);
    if (!committed) throw new Error('Idempotent access policy save returned no commit receipt.');
    return this.restoreResult(committed.result);
  }

  private restoreResult(result: Record<string, unknown>): AccessPolicy {
    const snapshot = result.snapshot as ReturnType<AccessPolicy['toSnapshot']> | undefined;
    if (!snapshot) throw new Error('Stored PCCUsers access policy idempotency result is malformed.');
    return AccessPolicy.restore(snapshot as Parameters<typeof AccessPolicy.restore>[0]);
  }
}
