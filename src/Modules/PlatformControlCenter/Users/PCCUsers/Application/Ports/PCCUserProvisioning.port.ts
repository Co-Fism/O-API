import { AccountControlStatus } from '../../Domain/Enums/PCCUsers.enums.js';

export interface PCCUserRegistryRecord {
  userId:string; schemaVersion:number; revision:number; provisioningState:string;
  lastEventId:string; createdAt?:Date; updatedAt?:Date;
}
export interface PCCUserProvisioningRepository {
  registerUser(userId:string,actorId:string,initialStatus:AccountControlStatus,idempotencyKey?:string):Promise<PCCUserRegistryRecord>;
  findByUserId(userId:string):Promise<PCCUserRegistryRecord|null>;
  hasAccessProfile(userId:string):Promise<boolean>;
  getAccountControlProfile(userId:string):Promise<{status:AccountControlStatus;version:number}|null>;
}
export const PCC_USER_PROVISIONING_REPOSITORY=Symbol('PCC_USER_PROVISIONING_REPOSITORY');
