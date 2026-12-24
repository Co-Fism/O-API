import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PermissionCatalogRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { PermissionDefinition } from '../../Domain/Entities/PCCUsers.entities.js';
import { PermissionCode } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { PermissionRisk } from '../../Domain/Enums/PCCUsers.enums.js';
import { PCCPermissionCatalogSchema,PCCPermissionCatalogDocument } from '../Schemas/PCCPermissionCatalog.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
@Injectable()
export class MongoPermissionCatalogRepository implements PermissionCatalogRepository {
  constructor(@InjectModel(PCCPermissionCatalogSchema.name) private readonly model:Model<PCCPermissionCatalogDocument>,private readonly committer:MongoPCCUsersAggregateCommitter){}
  async findByCode(code:PermissionCode):Promise<PermissionDefinition|null>{
    const raw=await this.model.findOne({code:code.getValue()}).lean().exec();
    if(!raw)return null;const doc=PCCUsersMongoMapper.fromPersistence<any>(raw);
    return PermissionDefinition.restore({code:doc.code,resource:doc.resource,action:doc.action,risk:doc.risk as PermissionRisk,delegable:doc.delegable,systemOwned:doc.systemOwned,active:doc.active,version:doc.version});
  }
  async findActive(code:string):Promise<{code:string;resource:string;delegable:boolean;risk:string}|null>{
    const raw=await this.model.findOne({code:PermissionCode.create(code).getValue(),active:true}).lean().exec();
    if(!raw)return null;const doc=PCCUsersMongoMapper.fromPersistence<any>(raw);
    return {code:doc.code,resource:doc.resource,delegable:doc.delegable,risk:doc.risk};
  }
  async listActive():Promise<readonly PermissionDefinition[]>{
    const docs=await this.model.find({active:true}).lean().exec();
    return docs.map(raw=>{const doc=PCCUsersMongoMapper.fromPersistence<any>(raw);return PermissionDefinition.restore({code:doc.code,resource:doc.resource,action:doc.action,risk:doc.risk as PermissionRisk,delegable:doc.delegable,systemOwned:doc.systemOwned,active:doc.active,version:doc.version});});
  }
  async save(definition:PermissionDefinition,expectedVersion?:number):Promise<void>{
    const snapshot=definition.toSnapshot(),expected=expectedVersion??0;
    await this.committer.commit({stateModel:this.model,aggregate:definition,aggregateType:'PERMISSION_DEFINITION',aggregateId:snapshot.code,snapshot:snapshot as Record<string,unknown>,filter:expected===0?{code:snapshot.code,$or:[{version:0},{version:{$exists:false}}]}:{code:snapshot.code,version:expected},expectedVersion:expected,upsert:expected===0,conflictCode:'PCC_USERS_PERMISSION_CATALOG_CONFLICT',conflictMessage:'Permission catalog entry changed concurrently.'});
  }
}
