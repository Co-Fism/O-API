import test from 'node:test';
import assert from 'node:assert/strict';
import { PCCUsersService } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.ts';

function activeProfile(roles=[]) {
  const period={isActive:()=>true};
  return {
    version:1,
    getRoleAssignments:()=>roles.map(roleId=>({roleId,status:'ACTIVE',period})),
    getLevelAssignments:()=>[],
    getPermissionAssignments:()=>[],
  };
}

test('new identity receives only the canonical USER Role through a target-scoped system command',async()=>{
  const profile=activeProfile();
  let command;
  const service=new PCCUsersService(
    {registerUser:async(...args)=>({userId:args[0],provisioningState:'REGISTERED'})},
    {findByUserId:async()=>profile},
    {findByKey:async key=>key==='user'?{id:{getValue:()=> 'pcc.role.user'},isActive:()=>true,isAssignable:()=>true}:null},
    {},
    {execute:async input=>{command=input;}},
  );
  const result=await service.registerNewUser('new-user-1','ACTIVE');
  assert.equal(result.userId,'new-user-1');
  assert.equal(command.roleId,'pcc.role.user');
  assert.equal(command.actor.authority.hasCapability('mayAssignRoles'),true);
  assert.equal(command.actor.authority.maxRoleRank,1);
  assert.equal(command.actor.authority.canManage((await import('../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.ts')).AccessScope.create('RESOURCE','users','new-user-1')),true);
  assert.equal(command.actor.authority.canManage((await import('../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.ts')).AccessScope.create('RESOURCE','users','other-user')),false);
});

test('new identity provisioning refuses to overwrite an existing PCC Role',async()=>{
  const profile=activeProfile(['pcc.role.admin']);
  const service=new PCCUsersService(
    {registerUser:async()=>({userId:'new-user-2'})},
    {findByUserId:async()=>profile},
    {findByKey:async()=>({id:{getValue:()=> 'pcc.role.user'},isActive:()=>true,isAssignable:()=>true})},
    {},
    {execute:async()=>{assert.fail('must not assign over an existing Role');}},
  );
  await assert.rejects(()=>service.registerNewUser('new-user-2','ACTIVE'),/conflicting PCC Role/);
});

test('PCCUsers exposes no SellerApplication-specific provisioning command',()=>{
  assert.equal(typeof PCCUsersService.prototype.provisionSellerAccessFromApprovedApplication,'undefined');
});


test('credential registration provisions canonical CUSTOMER Role and CUSTOMER.NEW Level',async()=>{
  const profile={
    version:1,
    roles:[],
    levels:[],
    getRoleAssignments(){return this.roles;},
    getLevelAssignments(){return this.levels;},
    getPermissionAssignments(){return [];},
  };
  let roleCommand;
  let levelCommand;
  const service=new PCCUsersService(
    {registerUser:async()=>({userId:'customer-user-1'})},
    {findByUserId:async()=>profile},
    {findByKey:async key=>key==='customer'?{id:{getValue:()=> 'pcc.role.customer'},isActive:()=>true,isAssignable:()=>true}:null},
    {findByKey:async key=>key==='customer.new'?{id:{getValue:()=> 'pcc.level.customer.new'},getRoleKey:()=> 'customer',isActive:()=>true}:null},
    {execute:async input=>{
      roleCommand=input;
      profile.roles=[{roleId:input.roleId,status:'ACTIVE',period:{isActive:()=>true}}];
      profile.version+=1;
    }},
    {execute:async input=>{
      levelCommand=input;
      profile.levels=[{roleId:input.roleId,levelId:input.levelId,status:'ACTIVE',period:{isActive:()=>true}}];
      profile.version+=1;
    }},
  );
  await service.registerNewUser('customer-user-1','DISABLED','CUSTOMER');
  assert.equal(roleCommand.roleId,'pcc.role.customer');
  assert.equal(levelCommand.roleId,'pcc.role.customer');
  assert.equal(levelCommand.levelId,'pcc.level.customer.new');
  assert.equal(roleCommand.actor.authority.maxRoleRank,1);
  assert.equal(levelCommand.actor.authority.maxRoleRank,1);
  assert.equal(levelCommand.actor.authority.maxLevelRank,0);
  assert.equal(levelCommand.actor.authority.hasCapability('mayAssignLevels'),true);
});
