import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { DelegationGrantRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { DelegationGrant } from '../../Domain/Entities/PCCUsers.entities.js';
import { UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { DelegationStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { PCCDelegationSchema,PCCDelegationDocument } from '../Schemas/PCCDelegation.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
@Injectable()
export class MongoDelegationGrantRepository implements DelegationGrantRepository {
  constructor(@InjectModel(PCCDelegationSchema.name) private readonly model:Model<PCCDelegationDocument>,private readonly committer:MongoPCCUsersAggregateCommitter){}
  private restore(raw:any):DelegationGrant{const doc=PCCUsersMongoMapper.fromPersistence<any>(raw);return DelegationGrant.restore({id:doc.id,grantorId:doc.grantorId,granteeId:doc.granteeId,operations:doc.operations,targetClasses:doc.targetClasses,ceiling:doc.ceiling,scopes:doc.scopes,startsAt:doc.startsAt,endsAt:doc.endsAt,status:doc.status as DelegationStatus,version:doc.version});}
  async findById(id:string):Promise<DelegationGrant|null>{const doc=await this.model.findOne({id}).lean().exec();return doc?this.restore(doc):null;}
  async findActiveForGrantee(userId:UserId,at=new Date()):Promise<readonly DelegationGrant[]>{const docs=await this.model.find({granteeId:userId.getValue(),status:DelegationStatus.ACTIVE,startsAt:{$lte:at},$or:[{endsAt:null},{endsAt:{$gt:at}}]}).lean().exec();return docs.map(doc=>this.restore(doc));}
  async save(grant:DelegationGrant,expectedVersion?:number):Promise<void>{
    const s=grant.toSnapshot(),expected=expectedVersion??0;
    await this.committer.commit({stateModel:this.model,aggregate:grant,aggregateType:'DELEGATION_GRANT',aggregateId:s.id,snapshot:s as Record<string,unknown>,filter:expected===0?{id:s.id,$or:[{version:0},{version:{$exists:false}}]}:{id:s.id,version:expected},expectedVersion:expected,upsert:expected===0,conflictCode:'PCC_USERS_DELEGATION_CONFLICT',conflictMessage:'Delegation changed concurrently.'});
  }
}
