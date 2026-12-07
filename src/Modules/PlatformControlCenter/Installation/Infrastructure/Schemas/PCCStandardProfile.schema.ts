
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { PCCStandardTier } from '../../Domain/Enums/PCCStandardTier.enum.js';
export type PCCStandardProfileDocument=HydratedDocument<PCCStandardProfileSchema>;
/** Installation capability profile. N/B/E is not a user attribute. */
@Schema({collection:'pcc_standard_profiles',timestamps:true,versionKey:false,strict:'throw'})
export class PCCStandardProfileSchema {
  @Prop({type:String,required:true,immutable:true,trim:true}) installationId!:string;
  @Prop({type:String,enum:PCCStandardTier,required:true,default:PCCStandardTier.NORMAL}) standardTier!:PCCStandardTier;
  @Prop({type:Number,required:true,default:1,min:1}) schemaVersion!:number;
  @Prop({type:Number,required:true,default:1,min:1}) revision!:number;
  @Prop({type:String,required:true,default:'ACTIVE',enum:['ACTIVE','MIGRATION_REQUIRED']}) state!:string;
  createdAt!:Date;updatedAt!:Date;
}
export const PCCStandardProfileSchemaFactory=SchemaFactory.createForClass(PCCStandardProfileSchema);
PCCStandardProfileSchemaFactory.index({installationId:1},{unique:true,name:'uq_pcc_standard_profile_installation'});
