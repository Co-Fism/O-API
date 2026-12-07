import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PermissionCatalogRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { PermissionDefinition } from '../../Domain/Entities/PCCUsers.entities.js';
import { PermissionCode } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PermissionRisk } from '../../Domain/Enums/PCCUsers.enums.js';
import { domainError,PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCPermissionCatalogSchema,PCCPermissionCatalogDocument } from '../Schemas/PCCPermissionCatalog.schema.js';

@Injectable()
export class MongoPermissionCatalogRepository implements PermissionCatalogRepository {
  constructor(@InjectModel(PCCPermissionCatalogSchema.name) private readonly model:Model<PCCPermissionCatalogDocument>){}
  async findByCode(code:PermissionCode):Promise<PermissionDefinition|null>{
    const doc=await this.model.findOne({code:code.getValue()}).lean().exec();
    return doc?PermissionDefinition.restore({code:doc.code,resource:doc.resource,action:doc.action,risk:doc.risk as PermissionRisk,delegable:doc.delegable,systemOwned:doc.systemOwned,active:doc.active,version:doc.version}):null;
  }
  async findActive(code:string):Promise<{code:string;delegable:boolean;risk:string}|null>{
    const doc=await this.model.findOne({code:PermissionCode.create(code).getValue(),active:true}).lean().exec();
    return doc?{code:doc.code,delegable:doc.delegable,risk:doc.risk}:null;
  }
  async listActive():Promise<readonly PermissionDefinition[]>{
    const docs=await this.model.find({active:true}).lean().exec();
    return docs.map(doc=>PermissionDefinition.restore({code:doc.code,resource:doc.resource,action:doc.action,risk:doc.risk as PermissionRisk,delegable:doc.delegable,systemOwned:doc.systemOwned,active:doc.active,version:doc.version}));
  }
  async save(definition:PermissionDefinition,expectedVersion?:number):Promise<void>{
    const snapshot=definition.toSnapshot(),expected=expectedVersion??0;
    const filter=expected===0?{code:snapshot.code,$or:[{version:0},{version:{$exists:false}}]}:{code:snapshot.code,version:expected};
    const result=await this.model.updateOne(filter,{$set:snapshot},{upsert:expected===0}).exec();
    if(result.matchedCount===0&&result.upsertedCount===0)domainError('PCC_USERS_PERMISSION_CATALOG_CONFLICT',PCCUsersErrorReason.CONFLICT,'Permission catalog entry changed concurrently.');
  }
}
