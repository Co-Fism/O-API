import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AccessChangeRequestRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { AccessChangeRequest } from '../../Domain/Entities/PCCUsers.entities.js';
import { AccessChangeRequestStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { domainError,PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCAccessChangeRequestSchema,PCCAccessChangeRequestDocument } from '../Schemas/PCCAccessChangeRequest.schema.js';
@Injectable()
export class MongoAccessChangeRequestRepository implements AccessChangeRequestRepository {
  constructor(@InjectModel(PCCAccessChangeRequestSchema.name) private readonly model:Model<PCCAccessChangeRequestDocument>){}
  async findById(id:string):Promise<AccessChangeRequest|null>{const d=await this.model.findOne({id}).lean().exec();return d?AccessChangeRequest.restore({id:d.id,requesterId:d.requesterId,targetUserId:d.targetUserId,changeType:d.changeType,payload:d.payload,reason:d.reason,requiredApprovals:d.requiredApprovals,expiresAt:d.expiresAt,approvals:d.approvals as never,status:d.status as AccessChangeRequestStatus,version:d.version}):null;}
  async save(request:AccessChangeRequest,expectedVersion?:number):Promise<void>{const s=request.toSnapshot(),expected=expectedVersion??0;const filter=expected===0?{id:s.id,$or:[{version:0},{version:{$exists:false}}]}:{id:s.id,version:expected};const result=await this.model.updateOne(filter,{$set:s},{upsert:expected===0}).exec();if(!result.matchedCount&&!result.upsertedCount)domainError('PCC_USERS_ACCESS_CHANGE_CONFLICT',PCCUsersErrorReason.CONFLICT,'Access change request changed concurrently.');}
}
