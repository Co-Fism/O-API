import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserGroupRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { UserGroup } from '../../Domain/Entities/UserGroup.entity.js';
import { PCCUserGroupSchema,PCCUserGroupDocument } from '../Schemas/PCCUserGroup.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
@Injectable()
export class MongoUserGroupRepository implements UserGroupRepository {
  constructor(@InjectModel(PCCUserGroupSchema.name) private readonly model:Model<PCCUserGroupDocument>,private readonly committer:MongoPCCUsersAggregateCommitter){}
  async findById(id:string):Promise<UserGroup|null>{
    const raw=await this.model.findOne({groupId:id}).lean().exec();
    if(!raw)return null;const doc=PCCUsersMongoMapper.fromPersistence<any>(raw);
    return UserGroup.restore({id:doc.groupId,name:doc.name,createdBy:doc.createdBy,version:doc.version,members:doc.members as never});
  }
  async save(group:UserGroup,expectedVersion?:number):Promise<void>{
    const snapshot=group.toSnapshot(),expected=expectedVersion??0;
    await this.committer.commit({stateModel:this.model,aggregate:group,aggregateType:'USER_GROUP',aggregateId:snapshot.id,snapshot:{groupId:snapshot.id,name:snapshot.name,createdBy:snapshot.createdBy,members:snapshot.members,version:snapshot.version},filter:expected===0?{groupId:snapshot.id,$or:[{version:0},{version:{$exists:false}}]}:{groupId:snapshot.id,version:expected},expectedVersion:expected,upsert:expected===0,conflictCode:'PCC_USERS_GROUP_CONCURRENCY_CONFLICT',conflictMessage:'UserGroup changed concurrently; reload before retrying.'});
  }
}
