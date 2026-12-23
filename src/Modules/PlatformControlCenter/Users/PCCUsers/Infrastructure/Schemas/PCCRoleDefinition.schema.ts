import { Prop,Schema,SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
export type PCCRoleDefinitionDocument=HydratedDocument<PCCRoleDefinitionSchema>;
@Schema({collection:'pcc_role_definitions',timestamps:true,versionKey:false,strict:'throw'})
export class PCCRoleDefinitionSchema {
  @Prop({type:String,required:true,immutable:true}) id!:string;
  @Prop({type:String,required:true,lowercase:true,trim:true}) key!:string;
  @Prop({type:String,required:true,trim:true}) name!:string;
  @Prop({type:String,default:''}) description!:string;
  @Prop({type:String,required:true,enum:['BUILT_IN','CUSTOM']}) kind!:string;
  @Prop({type:Number,required:true,min:0}) rank!:number;
  @Prop({type:Boolean,required:true,default:false}) protectedRole!:boolean;
  @Prop({type:Boolean,required:true,default:false}) adminRole!:boolean;
  @Prop({type:Boolean,required:true,default:true}) assignable!:boolean;
  @Prop({type:[String],required:true,default:[]}) permissions!:string[];
  @Prop({type:[{permissionCode:{type:String,required:true},scope:{type:{type:String,required:true,enum:['PLATFORM','TENANT','RESOURCE','SELF','OWNED_RESOURCES']},resource:{type:String,required:true},resourceId:{type:String,default:null}}}],default:[]}) permissionGrants!: {permissionCode:string;scope:{type:string;resource:string;resourceId:string|null}}[];
  @Prop({type:String,required:true,immutable:true}) createdBy!:string;
  @Prop({type:Boolean,required:true,default:true}) active!:boolean;
  @Prop({type:Number,required:true,min:1}) version!:number;
}
export const PCCRoleDefinitionSchemaFactory=SchemaFactory.createForClass(PCCRoleDefinitionSchema);
PCCRoleDefinitionSchemaFactory.index({id:1},{unique:true,name:'uq_pcc_role_definition_id'});
PCCRoleDefinitionSchemaFactory.index({key:1},{unique:true,name:'uq_pcc_role_definition_key'});
PCCRoleDefinitionSchemaFactory.index({active:1,rank:1},{name:'ix_pcc_role_definition_active_rank'});
