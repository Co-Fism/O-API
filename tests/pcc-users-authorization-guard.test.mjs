import test from 'node:test';
import assert from 'node:assert/strict';
import { RolesGuard } from '../src/Shared/Guards/Roles.guard.ts';

function context(requiredRoles,user) {
  return {
    getHandler:()=>({}),
    getClass:()=>({}),
    switchToHttp:()=>({getRequest:()=>({user})}),
  };
}
function guardFor(requiredRoles,access,user) {
  const reflector={getAllAndOverride:()=>requiredRoles};
  const pccUsers={getEffectiveAccessProfile:async()=>access};
  return new RolesGuard(reflector,pccUsers);
}

test('PCC ENFORCE denies a legacy ADMIN token when PCC grants only CUSTOMER',async()=>{
  const previous=process.env.PCC_AUTHORIZATION_MODE;
  process.env.PCC_AUTHORIZATION_MODE='ENFORCE';
  try {
    const user={sub:'user-1',role:'ADMIN'};
    const guard=guardFor(['ADMIN'],{roles:[{key:'CUSTOMER'}],levels:[]},user);
    await assert.rejects(()=>guard.canActivate(context(['ADMIN'],user)),error=>error.getStatus?.()===403);
  } finally {
    if(previous===undefined)delete process.env.PCC_AUTHORIZATION_MODE;else process.env.PCC_AUTHORIZATION_MODE=previous;
  }
});

test('PCC ENFORCE authorizes only when the required Role is assigned in PCC',async()=>{
  const previous=process.env.PCC_AUTHORIZATION_MODE;
  process.env.PCC_AUTHORIZATION_MODE='ENFORCE';
  try {
    const user={sub:'user-1',role:'CUSTOMER'};
    const request=context(['CUSTOMER'],user);
    const guard=guardFor(['CUSTOMER'],{roles:[{key:'CUSTOMER'}],levels:[{key:'LOYAL'}]},user);
    assert.equal(await guard.canActivate(request),true);
    assert.deepEqual(request.switchToHttp().getRequest().user.pccRoles,['CUSTOMER']);
    assert.equal(request.switchToHttp().getRequest().user.pccAuthorizationMode,'ENFORCE');
  } finally {
    if(previous===undefined)delete process.env.PCC_AUTHORIZATION_MODE;else process.env.PCC_AUTHORIZATION_MODE=previous;
  }
});

test('PCC SHADOW preserves legacy decision while exposing PCC evaluation',async()=>{
  const previous=process.env.PCC_AUTHORIZATION_MODE;
  delete process.env.PCC_AUTHORIZATION_MODE;
  try {
    const user={sub:'user-1',role:'ADMIN'};
    const request=context(['ADMIN'],user);
    const guard=guardFor(['ADMIN'],{roles:[{key:'CUSTOMER'}],levels:[]},user);
    assert.equal(await guard.canActivate(request),true);
    assert.deepEqual(request.switchToHttp().getRequest().user.pccRoles,['CUSTOMER']);
    assert.equal(request.switchToHttp().getRequest().user.pccAuthorizationMode,'SHADOW');
  } finally {
    if(previous!==undefined)process.env.PCC_AUTHORIZATION_MODE=previous;
  }
});

test('PCC authorization resolver outage fails closed even in SHADOW mode',async()=>{
  const previous=process.env.PCC_AUTHORIZATION_MODE;
  process.env.PCC_AUTHORIZATION_MODE='SHADOW';
  try {
    const reflector={getAllAndOverride:()=>['CUSTOMER']};
    const pccUsers={getEffectiveAccessProfile:async()=>{throw new Error('integrity failure');}};
    const user={sub:'user-1',role:'CUSTOMER'};
    const guard=new RolesGuard(reflector,pccUsers);
    await assert.rejects(()=>guard.canActivate(context(['CUSTOMER'],user)),error=>error.getStatus?.()===503);
  } finally {
    if(previous===undefined)delete process.env.PCC_AUTHORIZATION_MODE;else process.env.PCC_AUTHORIZATION_MODE=previous;
  }
});
