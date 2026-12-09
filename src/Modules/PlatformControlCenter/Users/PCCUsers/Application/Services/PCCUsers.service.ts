import { AccountControlStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PCCUserProvisioningRepository, PCCUserRegistryRecord } from '../Ports/PCCUserProvisioning.port.js';

/** Application orchestration only; no NestJS, Mongoose or database model dependency. */
export class PCCUsersService {
  constructor(private readonly provisioning:PCCUserProvisioningRepository) {}
  registerUser(userId:string,initialStatus:AccountControlStatus,actorId='system:user-provisioning',idempotencyKey?:string):Promise<PCCUserRegistryRecord> {
    return this.provisioning.registerUser(UserId.create(userId).getValue(),UserId.create(actorId).getValue(),initialStatus,idempotencyKey);
  }
  findByUserId(userId:string):Promise<PCCUserRegistryRecord|null> {
    return this.provisioning.findByUserId(UserId.create(userId).getValue());
  }
  hasAccessProfile(userId:string):Promise<boolean> {
    return this.provisioning.hasAccessProfile(UserId.create(userId).getValue());
  }
  getAccountControlProfile(userId:string):Promise<{status:AccountControlStatus;version:number}|null> {
    return this.provisioning.getAccountControlProfile(UserId.create(userId).getValue());
  }
}
