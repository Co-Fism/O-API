import { AccessPolicy,AccessPolicyRule } from '../../Domain/Entities/PCCUsers.entities.js';
import { AccessPolicyRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { PermissionCatalogValidator } from '../../Domain/Services/PCCUsers.domain-services.js';
import { ActorContext,PermissionCode } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';

/** Policy ALLOW rules require assignable permissions; DENY rules require a known active catalog entry. */
export class CreateAccessPolicyUseCase {
  constructor(private readonly policies:AccessPolicyRepository,private readonly catalog:PermissionCatalogValidator){}
  async execute(input:{id?:string;name:string;priority:number;rules:readonly AccessPolicyRule[];createdBy:string;actor:ActorContext}):Promise<AccessPolicy>{
    for(const rule of input.rules)for(const rawCode of rule.permissionCodes){
      const code=PermissionCode.create(rawCode);
      if(rule.effect==='ALLOW')await this.catalog.assertAssignable(code);
      else await this.catalog.assertKnown(code);
    }
    const policy=AccessPolicy.create({...((input.id)?{id:input.id}:{}),name:input.name,priority:input.priority,rules:input.rules,createdBy:input.createdBy},input.actor);
    await this.policies.save(policy,0);
    return policy;
  }
}
