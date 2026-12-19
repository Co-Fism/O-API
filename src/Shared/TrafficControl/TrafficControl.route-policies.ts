import type { TrafficControlPolicy } from './TrafficControl.types.js';
import type { TrafficControlResourceProfile } from './TrafficControlResourceDiscovery.service.js';

interface RouteBudget {
  method: string; route: string; module: string; operation: string;
  ipSecond: number; ipMinute: number; aggregateSecond: number;
}

const ROUTES: readonly RouteBudget[] = [
  {method:'GET',route:'/users/me',module:'user',operation:'read',ipSecond:3,ipMinute:60,aggregateSecond:80},
  {method:'PATCH',route:'/users/me',module:'user',operation:'update',ipSecond:1,ipMinute:20,aggregateSecond:8},
  {method:'POST',route:'/users/register-customer',module:'user',operation:'create',ipSecond:1,ipMinute:5,aggregateSecond:3},
  {method:'POST',route:'/users/login/email-password',module:'user',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'POST',route:'/users/login/phone-password',module:'user',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'POST',route:'/users/login/username-password',module:'user',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'POST',route:'/users/login/check-identifier',module:'user',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'POST',route:'/users/me/email/verification/otp',module:'user',operation:'create',ipSecond:1,ipMinute:5,aggregateSecond:3},
  {method:'POST',route:'/users/me/password/otp',module:'user',operation:'create',ipSecond:1,ipMinute:5,aggregateSecond:3},
  {method:'POST',route:'/auth/otp/request',module:'auth',operation:'create',ipSecond:1,ipMinute:5,aggregateSecond:3},
  {method:'POST',route:'/auth/otp/verify',module:'auth',operation:'create',ipSecond:2,ipMinute:10,aggregateSecond:5},
  {method:'POST',route:'/auth/logout',module:'auth',operation:'create',ipSecond:2,ipMinute:30,aggregateSecond:10},
  {method:'POST',route:'/auth/logout-all',module:'auth',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'POST',route:'/addresses/v2',module:'address',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'GET',route:'/addresses/v2',module:'address',operation:'read',ipSecond:2,ipMinute:30,aggregateSecond:30},
  {method:'GET',route:'/addresses/v2/default',module:'address',operation:'read',ipSecond:2,ipMinute:30,aggregateSecond:20},
  {method:'GET',route:'/addresses/v2/:id',module:'address',operation:'read',ipSecond:2,ipMinute:30,aggregateSecond:20},
  {method:'PATCH',route:'/addresses/v2/:id',module:'address',operation:'update',ipSecond:1,ipMinute:15,aggregateSecond:5},
  {method:'POST',route:'/addresses/v2/:id/default',module:'address',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'DELETE',route:'/addresses/v2/:id',module:'address',operation:'delete',ipSecond:1,ipMinute:10,aggregateSecond:4},
  {method:'GET',route:'/products',module:'product',operation:'read',ipSecond:3,ipMinute:100,aggregateSecond:50},
  {method:'GET',route:'/products/:id',module:'product',operation:'read',ipSecond:5,ipMinute:120,aggregateSecond:60},
  {method:'POST',route:'/products',module:'product',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'PATCH',route:'/products/:id',module:'product',operation:'update',ipSecond:1,ipMinute:20,aggregateSecond:8},
  {method:'POST',route:'/products/:id/images',module:'product',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:2},
  {method:'GET',route:'/categories',module:'category',operation:'read',ipSecond:3,ipMinute:100,aggregateSecond:40},
  {method:'POST',route:'/categories',module:'category',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:3},
  {method:'GET',route:'/cart',module:'cart',operation:'read',ipSecond:3,ipMinute:60,aggregateSecond:30},
  {method:'POST',route:'/cart/items',module:'cart',operation:'create',ipSecond:2,ipMinute:30,aggregateSecond:15},
  {method:'PATCH',route:'/cart/items/:productId',module:'cart',operation:'update',ipSecond:2,ipMinute:30,aggregateSecond:15},
  {method:'DELETE',route:'/cart/items/:productId',module:'cart',operation:'delete',ipSecond:2,ipMinute:30,aggregateSecond:10},
  {method:'POST',route:'/orders/checkout',module:'order',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:3},
  {method:'GET',route:'/orders/my-orders',module:'order',operation:'read',ipSecond:2,ipMinute:30,aggregateSecond:15},
  {method:'POST',route:'/orders/:id/pay-wallet',module:'order',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:3},
  {method:'POST',route:'/payments/initiate',module:'payment',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:3},
  {method:'GET',route:'/payments/verify',module:'payment',operation:'read',ipSecond:2,ipMinute:20,aggregateSecond:8},
  {method:'POST',route:'/payments/cancel/:authority',module:'payment',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:3},
  {method:'POST',route:'/reviews',module:'review',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'GET',route:'/reviews/product/:productId',module:'review',operation:'read',ipSecond:2,ipMinute:60,aggregateSecond:20},
  {method:'POST',route:'/reviews/:id/images',module:'review',operation:'create',ipSecond:1,ipMinute:5,aggregateSecond:2},
  {method:'GET',route:'/wallets/me',module:'wallet',operation:'read',ipSecond:2,ipMinute:40,aggregateSecond:15},
  {method:'POST',route:'/wallets/charge',module:'wallet',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:3},
  {method:'POST',route:'/support/tickets',module:'support',operation:'create',ipSecond:1,ipMinute:10,aggregateSecond:5},
  {method:'GET',route:'/support/tickets',module:'support',operation:'read',ipSecond:2,ipMinute:40,aggregateSecond:15},
];

const scaled = (value:number,factor:number) => Math.max(1,Math.floor(value*factor));

export function createDefaultTrafficControlPolicies(profile: TrafficControlResourceProfile): readonly TrafficControlPolicy[] {
  const factor=profile.capacityFactor;
  const result: TrafficControlPolicy[]=[
    {id:'default-http-per-ip',module:'*',operation:'*',method:'*',route:'*',enabled:true,scope:'server',subject:'ip',
      windows:[{limit:10*factor,windowMs:1000},{limit:100*factor,windowMs:60000},{limit:1000*factor,windowMs:3600000}]},
    {id:'default-http-total-server',module:'*',operation:'*',method:'*',route:'*',enabled:true,scope:'server',subject:'server',
      windows:[{limit:100*factor,windowMs:1000},{limit:3000*factor,windowMs:60000}]},
  ];
  for(const item of ROUTES){
    const suffix=item.route.toLowerCase().replace(/[^a-z0-9]+/g,'-');
    result.push(
      {id:`route-${item.method.toLowerCase()}-${suffix}-ip`,module:item.module,operation:item.operation,method:item.method,route:item.route,
       enabled:true,scope:'global',subject:'ip',windows:[{limit:scaled(item.ipSecond,factor),windowMs:1000},{limit:scaled(item.ipMinute,factor),windowMs:60000}]},
      {id:`route-${item.method.toLowerCase()}-${suffix}-aggregate`,module:item.module,operation:item.operation,method:item.method,route:item.route,
       enabled:true,scope:'global',subject:'server',windows:[{limit:scaled(item.aggregateSecond,factor),windowMs:1000},{limit:scaled(item.aggregateSecond*30,factor),windowMs:60000}]},
    );
  }
  return Object.freeze(result);
}

export function routePatternMatches(pattern:string,route:string):boolean{
  if(pattern==='*') return true;
  const expected=pattern.split('/').filter(Boolean),actual=route.split('/').filter(Boolean);
  return expected.length===actual.length && expected.every((part,index)=>part.startsWith(':')||part===actual[index]);
}

export function normalizeTrafficControlPath(path:string):string{
  const segments=path.split('?')[0]?.split('/').filter(Boolean)??[];
  while(segments.length>0&&['api','v1','v2'].includes(segments[0]!.toLowerCase())) segments.shift();
  return '/'+segments.join('/');
}
