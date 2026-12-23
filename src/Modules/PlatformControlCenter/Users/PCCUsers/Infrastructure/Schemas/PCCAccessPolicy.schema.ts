import { Prop,Schema,SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument,Schema as MongooseSchema } from 'mongoose';

export type PCCAccessPolicyDocument=HydratedDocument<PCCAccessPolicySchema>;

@Schema({_id:false,strict:'throw'})
export class PCCAccessPolicyScopeSchema {
  @Prop({type:String,required:true,enum:['PLATFORM','TENANT','RESOURCE','SELF','OWNED_RESOURCES']}) type!:string;
  @Prop({type:String,required:true,trim:true}) resource!:string;
  @Prop({type:String,default:null}) resourceId!:string|null;
}
export const PCCAccessPolicyScopeSchemaFactory=SchemaFactory.createForClass(PCCAccessPolicyScopeSchema);

@Schema({_id:false,strict:'throw'})
export class PCCAccessPolicyGrantSchema {
  @Prop({type:String,required:true,trim:true}) permissionCode!:string;
  @Prop({type:PCCAccessPolicyScopeSchemaFactory,required:true}) scope!:PCCAccessPolicyScopeSchema;
}
export const PCCAccessPolicyGrantSchemaFactory=SchemaFactory.createForClass(PCCAccessPolicyGrantSchema);

@Schema({_id:false,strict:'throw'})
export class PCCAccessPolicyRuleSchema {
  @Prop({type:[String],required:false}) subjectRoles?:string[];
  @Prop({type:[String],required:false}) subjectUserIds?:string[];
  // Retained as read/audit compatibility for old records. Never executable by itself.
  @Prop({type:[String],required:false,default:[]}) permissionCodes!:string[];
  @Prop({type:[PCCAccessPolicyGrantSchemaFactory],required:false,default:[]}) permissionGrants!:PCCAccessPolicyGrantSchema[];
  @Prop({type:String,required:true,trim:true}) resource!:string;
  @Prop({type:String,required:true,enum:['ALLOW','DENY']}) effect!:string;
  // Retained as a compatibility projection; authorization uses permissionGrants only.
  @Prop({type:[PCCAccessPolicyScopeSchemaFactory],required:false,default:[]}) scopes!:PCCAccessPolicyScopeSchema[];
  @Prop({type:MongooseSchema.Types.Mixed,required:false}) conditions?:Readonly<Record<string,string|number|boolean>>;
}
export const PCCAccessPolicyRuleSchemaFactory=SchemaFactory.createForClass(PCCAccessPolicyRuleSchema);

@Schema({collection:'pcc_access_policies',timestamps:true,versionKey:false,strict:'throw'})
export class PCCAccessPolicySchema {
  @Prop({type:String,required:true,immutable:true}) id!:string;
  @Prop({type:String,required:true,trim:true}) name!:string;
  @Prop({type:Number,required:true,min:0}) priority!:number;
  @Prop({type:[PCCAccessPolicyRuleSchemaFactory],required:true}) rules!:PCCAccessPolicyRuleSchema[];
  @Prop({type:String,required:true,enum:['DRAFT','ACTIVE','DISABLED','ARCHIVED']}) status!:string;
  @Prop({type:String,required:true,immutable:true}) createdBy!:string;
  @Prop({type:Number,required:true,min:1}) version!:number;
}
export const PCCAccessPolicySchemaFactory=SchemaFactory.createForClass(PCCAccessPolicySchema);
PCCAccessPolicySchemaFactory.index({id:1},{unique:true,name:'uq_pcc_access_policy_id'});
PCCAccessPolicySchemaFactory.index({status:1,priority:-1},{name:'ix_pcc_access_policy_status_priority'});
