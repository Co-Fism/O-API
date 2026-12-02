import { SellerApplicationException, SellerApplicationErrorReason } from '../Exceptions/SellerApplication.exception.js';
export interface SellerApplicationDocumentProps { id:string; storageKey:string; originalName:string; mimeType:string; size:number; uploadedAt:Date }
const MIME_TYPES=['application/pdf','image/jpeg','image/png','image/webp'];
export class SellerApplicationDocument {
 private constructor(private readonly props:SellerApplicationDocumentProps) {}
 static create(p:SellerApplicationDocumentProps):SellerApplicationDocument {
  if(!p.id?.trim()||!/^[0-9a-f-]{36}$/i.test(p.storageKey)||!p.originalName?.trim()||!MIME_TYPES.includes(p.mimeType)||!Number.isSafeInteger(p.size)||p.size<1||p.size>10*1024*1024||!(p.uploadedAt instanceof Date)||Number.isNaN(p.uploadedAt.getTime())) throw SellerApplicationException.ex(SellerApplicationErrorReason.DOCUMENT_INVALID);
  return new SellerApplicationDocument({...p,uploadedAt:new Date(p.uploadedAt)});
 }
 getId():string{return this.props.id}
 toPrimitives():SellerApplicationDocumentProps{return {...this.props,uploadedAt:new Date(this.props.uploadedAt)}}
}
