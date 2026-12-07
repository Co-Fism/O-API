import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserAccessProfileRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PCCUserAccessProfileSchema,PCCUserAccessProfileDocument } from '../Schemas/PCCUserAccessProfile.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
@Injectable()
export class MongoUserAccessProfileRepository implements UserAccessProfileRepository {
  constructor(@InjectModel(PCCUserAccessProfileSchema.name) private readonly model:Model<PCCUserAccessProfileDocument>,private readonly committer:MongoPCCUsersAggregateCommitter){}
  async findByUserId(id:UserId):Promise<UserAccessProfile|null>{
    const doc=await this.model.findOne({userId:id.getValue()}).lean().exec();
    if(!doc)return null;
    return UserAccessProfile.restore({userId:doc.userId,status:doc.status as never,roles:doc.roles as never,levels:doc.levels as never,permissions:doc.permissions as never,version:doc.version});
  }
  async save(profile:UserAccessProfile,expectedVersion?:number):Promise<void>{
    const snapshot=profile.toSnapshot(),expected=expectedVersion??0;
    await this.committer.commit({stateModel:this.model,aggregate:profile,aggregateType:'USER_ACCESS_PROFILE',aggregateId:snapshot.userId,snapshot:snapshot as Record<string,unknown>,filter:expected===0?{userId:snapshot.userId,$or:[{version:0},{version:{$exists:false}}]}:{userId:snapshot.userId,version:expected},expectedVersion:expected,upsert:expected===0,conflictCode:'PCC_USERS_CONCURRENCY_CONFLICT',conflictMessage:'User access profile changed concurrently; reload before retrying.'});
  }
}
