import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AccessChangeRequestRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { AccessChangeRequest } from '../../Domain/Entities/PCCUsers.entities.js';
import { AccessChangeRequestStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { PCCAccessChangeRequestSchema,PCCAccessChangeRequestDocument } from '../Schemas/PCCAccessChangeRequest.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
@Injectable()
export class MongoAccessChangeRequestRepository implements AccessChangeRequestRepository {
  constructor(@InjectModel(PCCAccessChangeRequestSchema.name) private readonly model:Model<PCCAccessChangeRequestDocument>,private readonly committer:MongoPCCUsersAggregateCommitter){}
  async findById(id:string):Promise<AccessChangeRequest|null>{const raw=await this.model.findOne({id}).lean().exec();if(!raw)return null;const d=PCCUsersMongoMapper.fromPersistence<any>(raw);return AccessChangeRequest.restore({id:d.id,requesterId:d.requesterId,targetUserId:d.targetUserId,changeType:d.changeType,payload:d.payload,reason:d.reason,requiredApprovals:d.requiredApprovals,expiresAt:d.expiresAt,approvals:d.approvals as never,status:d.status as AccessChangeRequestStatus,version:d.version});}
  async save(request:AccessChangeRequest,expectedVersion?:number):Promise<void>{
    const s=request.toSnapshot(),expected=expectedVersion??0;
    await this.committer.commit({stateModel:this.model,aggregate:request,aggregateType:'ACCESS_CHANGE_REQUEST',aggregateId:s.id,snapshot:s as Record<string,unknown>,filter:expected===0?{id:s.id,$or:[{version:0},{version:{$exists:false}}]}:{id:s.id,version:expected},expectedVersion:expected,upsert:expected===0,conflictCode:'PCC_USERS_ACCESS_CHANGE_CONFLICT',conflictMessage:'Access change request changed concurrently.'});
  }
}
