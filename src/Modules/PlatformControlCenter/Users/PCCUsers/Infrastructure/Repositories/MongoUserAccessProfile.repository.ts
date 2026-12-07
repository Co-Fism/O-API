import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserAccessProfileRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError,PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserAccessProfileSchema,PCCUserAccessProfileDocument } from '../Schemas/PCCUserAccessProfile.schema.js';

@Injectable()
export class MongoUserAccessProfileRepository implements UserAccessProfileRepository {
  constructor(@InjectModel(PCCUserAccessProfileSchema.name) private readonly model:Model<PCCUserAccessProfileDocument>){}
  async findByUserId(id:UserId):Promise<UserAccessProfile|null>{
    const doc=await this.model.findOne({userId:id.getValue()}).lean().exec();
    if(!doc)return null;
    return UserAccessProfile.restore({userId:doc.userId,status:doc.status as never,roles:doc.roles as never,levels:doc.levels as never,permissions:doc.permissions as never,version:doc.version});
  }
  async save(profile:UserAccessProfile,expectedVersion?:number):Promise<void>{
    const snapshot=profile.toSnapshot();
    const expected=expectedVersion??0;
    const filter=expected===0?{userId:snapshot.userId,$or:[{version:0},{version:{$exists:false}}]}:{userId:snapshot.userId,version:expected};
    const result=await this.model.updateOne(filter,{$set:snapshot},{upsert:expected===0}).exec();
    if(result.matchedCount===0&&result.upsertedCount===0)domainError('PCC_USERS_CONCURRENCY_CONFLICT',PCCUsersErrorReason.CONFLICT,'User access profile changed concurrently; reload before retrying.');
  }
}
