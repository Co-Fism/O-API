import { Prop,Schema,SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
export type PCCLevelDefinitionDocument=HydratedDocument<PCCLevelDefinitionSchema>;
@Schema({collection:'pcc_level_definitions',timestamps:true,versionKey:false,strict:'throw'})
export class PCCLevelDefinitionSchema {
  @Prop({type:String,required:true,immutable:true}) id!:string;
  @Prop({type:String,required:true,lowercase:true,trim:true}) key!:string;
  @Prop({type:String,required:true,trim:true}) name!:string;
  @Prop({type:String,required:true,enum:['BUILT_IN','CUSTOM']}) kind!:string;
  @Prop({type:Number,required:true,min:0}) rank!:number;
  @Prop({type:String,required:false,lowercase:true,trim:true,default:null}) roleKey!:string|null;
  @Prop({type:Boolean,required:true,default:false}) protectedLevel!:boolean;
  @Prop({type:Boolean,required:true,default:true}) active!:boolean;
  @Prop({type:Number,required:true,min:1}) version!:number;
}
export const PCCLevelDefinitionSchemaFactory=SchemaFactory.createForClass(PCCLevelDefinitionSchema);
PCCLevelDefinitionSchemaFactory.index({id:1},{unique:true,name:'uq_pcc_level_definition_id'});
PCCLevelDefinitionSchemaFactory.index({key:1},{unique:true,name:'uq_pcc_level_definition_key'});
PCCLevelDefinitionSchemaFactory.index({roleKey:1,active:1,rank:1},{name:'ix_pcc_level_definition_role_active_rank'});
