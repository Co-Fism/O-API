
export interface PCCUserRegistryRecord {
  userId:string; schemaVersion:number; revision:number; provisioningState:'REGISTERED'|'MIGRATION_REQUIRED';
  lastEventId:string; createdAt?:Date; updatedAt?:Date;
}
export interface PCCUserProvisioningRepository {
  registerUser(userId:string,actorId:string):Promise<PCCUserRegistryRecord>;
  findByUserId(userId:string):Promise<PCCUserRegistryRecord|null>;
}
export const PCC_USER_PROVISIONING_REPOSITORY=Symbol('PCC_USER_PROVISIONING_REPOSITORY');
