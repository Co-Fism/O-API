import { Prop,Schema,SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument,Schema as MongooseSchema } from 'mongoose';
export type PCCAccessChangeRequestDocument=HydratedDocument<PCCAccessChangeRequestSchema>;
@Schema({collection:'pcc_access_change_requests',timestamps:true,versionKey:false,strict:'throw'})
export class PCCAccessChangeRequestSchema {
  @Prop({type:String,required:true,immutable:true}) id!:string;
  @Prop({type:String,required:true,immutable:true,index:true}) requesterId!:string;
  @Prop({type:String,required:true,immutable:true,index:true}) targetUserId!:string;
  @Prop({type:String,required:true}) changeType!:string;
  @Prop({type:MongooseSchema.Types.Mixed,required:true}) payload!:Record<string,unknown>;
  @Prop({type:String,required:true}) reason!:string;
  @Prop({type:Number,required:true,min:1}) requiredApprovals!:number;
  @Prop({type:Date,required:true,index:true}) expiresAt!:Date;
  @Prop({type:[MongooseSchema.Types.Mixed],required:true,default:[]}) approvals!:unknown[];
  @Prop({type:String,required:true,enum:['PENDING','APPROVED','REJECTED','EXPIRED','CANCELLED','APPLIED']}) status!:string;
  @Prop({type:Number,required:true,min:1}) version!:number;
}
export const PCCAccessChangeRequestSchemaFactory=SchemaFactory.createForClass(PCCAccessChangeRequestSchema);
PCCAccessChangeRequestSchemaFactory.index({id:1},{unique:true,name:'uq_pcc_access_change_request_id'});
PCCAccessChangeRequestSchemaFactory.index({status:1,expiresAt:1},{name:'ix_pcc_access_change_request_pending_expiry'});
