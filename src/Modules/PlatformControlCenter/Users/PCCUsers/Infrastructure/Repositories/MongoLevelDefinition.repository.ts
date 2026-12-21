import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LevelDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { LevelDefinition } from '../../Domain/Entities/PCCUsers.entities.js';
import { LevelId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { LevelKind } from '../../Domain/Enums/PCCUsers.enums.js';
import { PCCLevelDefinitionSchema,PCCLevelDefinitionDocument } from '../Schemas/PCCLevelDefinition.schema.js';
import { MongoPCCUsersAggregateCommitter } from './MongoPCCUsersAggregateCommitter.js';
import { PCCUsersMongoMapper } from '../Mappers/PCCUsersMongoMapper.js';
@Injectable()
export class MongoLevelDefinitionRepository implements LevelDefinitionRepository {
  constructor(@InjectModel(PCCLevelDefinitionSchema.name) private readonly model:Model<PCCLevelDefinitionDocument>,private readonly committer:MongoPCCUsersAggregateCommitter){}
  private restore(raw:any):LevelDefinition{const doc=PCCUsersMongoMapper.fromPersistence<any>(raw);return LevelDefinition.restore({id:doc.id,key:doc.key,name:doc.name,kind:doc.kind as LevelKind,rank:doc.rank,roleKey:doc.roleKey??null,protectedLevel:doc.protectedLevel,active:doc.active,version:doc.version});}
  async findById(id:LevelId):Promise<LevelDefinition|null>{const doc=await this.model.findOne({id:id.getValue()}).lean().exec();return doc?this.restore(doc):null;}
  async findByKey(key:string):Promise<LevelDefinition|null>{const doc=await this.model.findOne({key:key.trim().toLowerCase()}).lean().exec();return doc?this.restore(doc):null;}
  async listActive():Promise<readonly LevelDefinition[]>{const docs=await this.model.find({active:true}).lean().exec();return docs.map(doc=>this.restore(doc));}
  async save(level:LevelDefinition,expectedVersion?:number):Promise<void>{
    const snapshot=level.toSnapshot(),expected=expectedVersion??0;
    await this.committer.commit({stateModel:this.model,aggregate:level,aggregateType:'LEVEL_DEFINITION',aggregateId:snapshot.id,snapshot:snapshot as Record<string,unknown>,filter:expected===0?{id:snapshot.id,$or:[{version:0},{version:{$exists:false}}]}:{id:snapshot.id,version:expected},expectedVersion:expected,upsert:expected===0,conflictCode:'PCC_USERS_LEVEL_CONCURRENCY_CONFLICT',conflictMessage:'Level definition changed concurrently.'});
  }
}
