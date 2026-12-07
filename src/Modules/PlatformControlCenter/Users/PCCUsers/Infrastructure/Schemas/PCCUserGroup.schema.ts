import { Prop,Schema,SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument,Schema as MongooseSchema } from 'mongoose';
export type PCCUserGroupDocument=HydratedDocument<PCCUserGroupSchema>;
@Schema({collection:'pcc_user_groups',timestamps:true,versionKey:false,strict:'throw'})
export class PCCUserGroupSchema {
  @Prop({type:String,required:true,immutable:true}) groupId!:string;
  @Prop({type:String,required:true,trim:true,maxlength:100}) name!:string;
  @Prop({type:String,required:true,immutable:true}) createdBy!:string;
  @Prop({type:[MongooseSchema.Types.Mixed],required:true,default:[]}) members!:unknown[];
  @Prop({type:Number,required:true,min:1}) version!:number;
  createdAt!:Date;updatedAt!:Date;
}
export const PCCUserGroupSchemaFactory=SchemaFactory.createForClass(PCCUserGroupSchema);
PCCUserGroupSchemaFactory.index({groupId:1},{unique:true,name:'uq_pcc_user_group_id'});
