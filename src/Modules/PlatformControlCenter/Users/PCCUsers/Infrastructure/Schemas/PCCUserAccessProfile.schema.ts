import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type PCCUserAccessProfileDocument=HydratedDocument<PCCUserAccessProfileSchema>;

@Schema({collection:'pcc_user_access_profiles',timestamps:true,versionKey:false,strict:'throw'})
export class PCCUserAccessProfileSchema {
  @Prop({type:String,required:true,immutable:true,trim:true}) userId!:string;
  @Prop({type:String,required:true,enum:['ACTIVE','LOCKED','SUSPENDED','RESTRICTED','DISABLED','DELETION_PENDING','DELETED']}) status!:string;
  @Prop({type:[MongooseSchema.Types.Mixed],required:true,default:[]}) roles!:unknown[];
  @Prop({type:[MongooseSchema.Types.Mixed],required:true,default:[]}) levels!:unknown[];
  @Prop({type:[MongooseSchema.Types.Mixed],required:true,default:[]}) permissions!:unknown[];
  @Prop({type:Number,required:true,min:1}) version!:number;
  createdAt!:Date;updatedAt!:Date;
}
export const PCCUserAccessProfileSchemaFactory=SchemaFactory.createForClass(PCCUserAccessProfileSchema);
PCCUserAccessProfileSchemaFactory.index({userId:1},{unique:true,name:'uq_pcc_user_access_profile_user'});
