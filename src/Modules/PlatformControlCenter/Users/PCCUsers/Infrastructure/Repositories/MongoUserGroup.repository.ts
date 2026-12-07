import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserGroupRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { UserGroup } from '../../Domain/Entities/UserGroup.entity.js';
import { domainError,PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserGroupSchema,PCCUserGroupDocument } from '../Schemas/PCCUserGroup.schema.js';
@Injectable()
export class MongoUserGroupRepository implements UserGroupRepository {
  constructor(@InjectModel(PCCUserGroupSchema.name) private readonly model:Model<PCCUserGroupDocument>){}
  async findById(id:string):Promise<UserGroup|null>{
    const doc=await this.model.findOne({groupId:id}).lean().exec();
    return doc?UserGroup.restore({id:doc.groupId,name:doc.name,createdBy:doc.createdBy,version:doc.version,members:doc.members as never}):null;
  }
  async save(group:UserGroup,expectedVersion?:number):Promise<void>{
    const snapshot=group.toSnapshot(),expected=expectedVersion??0;
    const filter=expected===0?{groupId:snapshot.id,$or:[{version:0},{version:{$exists:false}}]}:{groupId:snapshot.id,version:expected};
    const result=await this.model.updateOne(filter,{$set:{groupId:snapshot.id,name:snapshot.name,createdBy:snapshot.createdBy,members:snapshot.members,version:snapshot.version}},{upsert:expected===0}).exec();
    if(result.matchedCount===0&&result.upsertedCount===0)domainError('PCC_USERS_GROUP_CONCURRENCY_CONFLICT',PCCUsersErrorReason.CONFLICT,'UserGroup changed concurrently; reload before retrying.');
  }
}
