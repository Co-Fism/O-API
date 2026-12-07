import { Prop,Schema,SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument,Schema as MongooseSchema } from 'mongoose';
export type PCCDelegationDocument=HydratedDocument<PCCDelegationSchema>;
@Schema({collection:'pcc_delegation_grants',timestamps:true,versionKey:false,strict:'throw'})
export class PCCDelegationSchema {
  @Prop({type:String,required:true,immutable:true}) id!:string;
  @Prop({type:String,required:true,immutable:true}) grantorId!:string;
  @Prop({type:String,required:true,immutable:true}) granteeId!:string;
  @Prop({type:[String],required:true}) operations!:string[];
  @Prop({type:[String],required:true}) targetClasses!:string[];
  @Prop({type:MongooseSchema.Types.Mixed,required:true}) ceiling!:Record<string,unknown>;
  @Prop({type:[MongooseSchema.Types.Mixed],required:true}) scopes!:unknown[];
  @Prop({type:Date,required:true}) startsAt!:Date;
  @Prop({type:Date,default:null}) endsAt!:Date|null;
  @Prop({type:String,required:true,enum:['ACTIVE','SUSPENDED','EXPIRED','REVOKED']}) status!:string;
  @Prop({type:Number,required:true,min:1}) version!:number;
}
export const PCCDelegationSchemaFactory=SchemaFactory.createForClass(PCCDelegationSchema);
PCCDelegationSchemaFactory.index({id:1},{unique:true,name:'uq_pcc_delegation_id'});
PCCDelegationSchemaFactory.index({granteeId:1,status:1,endsAt:1},{name:'ix_pcc_delegation_grantee_status'});
