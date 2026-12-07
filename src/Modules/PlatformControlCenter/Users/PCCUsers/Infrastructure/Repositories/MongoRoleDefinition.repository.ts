import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { RoleDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { RoleDefinition } from '../../Domain/Entities/PCCUsers.entities.js';
import { RoleId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { RoleKind } from '../../Domain/Enums/PCCUsers.enums.js';
import { domainError,PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCRoleDefinitionSchema,PCCRoleDefinitionDocument } from '../Schemas/PCCRoleDefinition.schema.js';
@Injectable()
export class MongoRoleDefinitionRepository implements RoleDefinitionRepository {
  constructor(@InjectModel(PCCRoleDefinitionSchema.name) private readonly model:Model<PCCRoleDefinitionDocument>){}
  private restore(doc:any):RoleDefinition{return RoleDefinition.restore({id:doc.id,key:doc.key,name:doc.name,description:doc.description,kind:doc.kind as RoleKind,rank:doc.rank,protectedRole:doc.protectedRole,adminRole:doc.adminRole,permissions:doc.permissions,createdBy:doc.createdBy,active:doc.active,version:doc.version});}
  async findById(id:RoleId):Promise<RoleDefinition|null>{const doc=await this.model.findOne({id:id.getValue()}).lean().exec();return doc?this.restore(doc):null;}
  async findByKey(key:string):Promise<RoleDefinition|null>{const doc=await this.model.findOne({key:key.trim().toLowerCase()}).lean().exec();return doc?this.restore(doc):null;}
  async listActive():Promise<readonly RoleDefinition[]>{const docs=await this.model.find({active:true}).lean().exec();return docs.map(doc=>this.restore(doc));}
  async save(role:RoleDefinition,expectedVersion?:number):Promise<void>{
    const snapshot=role.toSnapshot(),expected=expectedVersion??0;
    const filter=expected===0?{id:snapshot.id,$or:[{version:0},{version:{$exists:false}}]}:{id:snapshot.id,version:expected};
    const result=await this.model.updateOne(filter,{$set:snapshot},{upsert:expected===0}).exec();
    if(result.matchedCount===0&&result.upsertedCount===0)domainError('PCC_USERS_ROLE_CONCURRENCY_CONFLICT',PCCUsersErrorReason.CONFLICT,'Role definition changed concurrently.');
  }
}
