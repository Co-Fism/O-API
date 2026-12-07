
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PCCUserProvisioningRepository, PCCUserRegistryRecord } from '../../Application/Ports/PCCUserProvisioning.port.js';
import { PCCUserRegistrySchema, PCCUserRegistryDocument } from '../Schemas/PCCUserRegistry.schema.js';
import { PCCUserEventSchema, PCCUserEventDocument } from '../Schemas/PCCUserEvent.schema.js';

@Injectable()
export class MongoPCCUserProvisioningRepository implements PCCUserProvisioningRepository {
  constructor(
    @InjectModel(PCCUserRegistrySchema.name) private readonly registry:Model<PCCUserRegistryDocument>,
    @InjectModel(PCCUserEventSchema.name) private readonly events:Model<PCCUserEventDocument>,
  ) {}
  async registerUser(userId:string,actorId:string):Promise<PCCUserRegistryRecord> {
    const eventId=`pcc-user:registered:${userId}:v1`;
    try {
      await this.events.updateOne({eventId},{$setOnInsert:{
        eventId,aggregateId:userId,eventType:'PCC_USER_REGISTERED',eventVersion:1,
        aggregateVersion:1,actorId,occurredAt:new Date(),
        payload:{schemaVersion:1,provisioningState:'REGISTERED'},
      }},{upsert:true}).exec();
      await this.registry.updateOne({userId},{$setOnInsert:{
        userId,schemaVersion:1,revision:1,provisioningState:'REGISTERED',lastEventId:eventId,
      }},{upsert:true}).exec();
    } catch(error) {
      const duplicateKey=typeof error==='object'&&error!==null&&'code' in error&&(error as {code?:number}).code===11000;
      if(!duplicateKey) throw error;
    }
    try {
      await this.registry.updateOne({userId},{$setOnInsert:{
        userId,schemaVersion:1,revision:1,provisioningState:'REGISTERED',lastEventId:eventId,
      }},{upsert:true}).exec();
    } catch(error) {
      const duplicateKey=typeof error==='object'&&error!==null&&'code' in error&&(error as {code?:number}).code===11000;
      if(!duplicateKey) throw error;
    }
    const record=await this.registry.findOne({userId}).lean().exec();
    if(!record) throw new Error('PCC user provisioning record was not persisted.');
    return {userId:record.userId,schemaVersion:record.schemaVersion,revision:record.revision,
      provisioningState:record.provisioningState,lastEventId:record.lastEventId,
      createdAt:record.createdAt,updatedAt:record.updatedAt};
  }
  async findByUserId(userId:string):Promise<PCCUserRegistryRecord|null> {
    const record=await this.registry.findOne({userId}).lean().exec();
    if(!record)return null;
    return {userId:record.userId,schemaVersion:record.schemaVersion,revision:record.revision,
      provisioningState:record.provisioningState,lastEventId:record.lastEventId,
      createdAt:record.createdAt,updatedAt:record.updatedAt};
  }
}
