import { Prop,Schema,SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument,Schema as MongooseSchema } from 'mongoose';
export type PCCAccessPolicyDocument=HydratedDocument<PCCAccessPolicySchema>;
@Schema({collection:'pcc_access_policies',timestamps:true,versionKey:false,strict:'throw'})
export class PCCAccessPolicySchema {
  @Prop({type:String,required:true,immutable:true}) id!:string;
  @Prop({type:String,required:true,trim:true}) name!:string;
  @Prop({type:Number,required:true,min:0}) priority!:number;
  @Prop({type:[MongooseSchema.Types.Mixed],required:true}) rules!:unknown[];
  @Prop({type:String,required:true,enum:['DRAFT','ACTIVE','DISABLED','ARCHIVED']}) status!:string;
  @Prop({type:String,required:true,immutable:true}) createdBy!:string;
  @Prop({type:Number,required:true,min:1}) version!:number;
}
export const PCCAccessPolicySchemaFactory=SchemaFactory.createForClass(PCCAccessPolicySchema);
PCCAccessPolicySchemaFactory.index({id:1},{unique:true,name:'uq_pcc_access_policy_id'});
PCCAccessPolicySchemaFactory.index({status:1,priority:-1},{name:'ix_pcc_access_policy_status_priority'});
