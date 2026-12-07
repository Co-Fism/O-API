import { Prop,Schema,SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
export type PCCPermissionCatalogDocument=HydratedDocument<PCCPermissionCatalogSchema>;
@Schema({collection:'pcc_permission_catalog',timestamps:true,versionKey:false,strict:'throw'})
export class PCCPermissionCatalogSchema {
  @Prop({type:String,required:true,immutable:true,lowercase:true,trim:true}) code!:string;
  @Prop({type:String,required:true,lowercase:true,trim:true}) resource!:string;
  @Prop({type:String,required:true,lowercase:true,trim:true}) action!:string;
  @Prop({type:String,required:true,enum:['LOW','NORMAL','HIGH','CRITICAL']}) risk!:string;
  @Prop({type:Boolean,required:true,default:false}) delegable!:boolean;
  @Prop({type:Boolean,required:true,default:false,immutable:true}) systemOwned!:boolean;
  @Prop({type:Boolean,required:true,default:true}) active!:boolean;
  @Prop({type:Number,required:true,min:1}) version!:number;
  createdAt!:Date;updatedAt!:Date;
}
export const PCCPermissionCatalogSchemaFactory=SchemaFactory.createForClass(PCCPermissionCatalogSchema);
PCCPermissionCatalogSchemaFactory.index({code:1},{unique:true,name:'uq_pcc_permission_code'});
PCCPermissionCatalogSchemaFactory.index({active:1,delegable:1,risk:1},{name:'ix_pcc_permission_assignable'});
