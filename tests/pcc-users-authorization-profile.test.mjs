import test from 'node:test';
import assert from 'node:assert/strict';
import { PCCUsersService } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.ts';

function fixtures({roles=[{id:'pcc.role.customer',key:'customer',rank:10}],levels=[],roleAssignments,levelAssignments}={}) {
  const roleMap=new Map(roles.map(role=>[role.id,{
    toSnapshot:()=>({id:role.id}),
    getKey:()=>role.key,
    getRank:()=>role.rank,
    isActive:()=>role.active!==false,
  }]));
  const levelMap=new Map(levels.map(level=>[level.id,{
    toSnapshot:()=>({id:level.id}),
    getKey:()=>level.key,
    getRank:()=>level.rank,
    getRoleKey:()=>level.roleKey,
    isActive:()=>level.active!==false,
  }]));
  const period={isActive:()=>true};
  const profile={
    version:3,
    getStatus:()=> 'ACTIVE',
    getRoleAssignments:()=>roleAssignments??roles.map(role=>({roleId:role.id,status:'ACTIVE',period})),
    getLevelAssignments:()=>levelAssignments??levels.map(level=>({roleId:level.roleId,levelId:level.id,status:'ACTIVE',period})),
  };
  const provisioning={
    registerUser:async()=>({}),findByUserId:async()=>({userId:'user-1'}),
    hasAccessProfile:async()=>true,
    getAccountControlProfile:async()=>({status:'ACTIVE',version:3}),
  };
  const profiles={findByUserId:async()=>profile};
  const roleRepository={findById:async id=>roleMap.get(id.getValue())??null};
  const levelRepository={findById:async id=>levelMap.get(id.getValue())??null};
  return new PCCUsersService(provisioning,profiles,roleRepository,levelRepository);
}

test('effective PCC access returns only currently assigned canonical Role and matching Level data',async()=>{
  const service=fixtures({
    roles:[{id:'pcc.role.customer',key:'customer',rank:10}],
    levels:[{id:'pcc.level.customer.loyal',key:'loyal',rank:4,roleKey:'customer',roleId:'pcc.role.customer'}],
  });
  const result=await service.getEffectiveAccessProfile('user-1');
  assert.deepEqual(result.roles,[{id:'pcc.role.customer',key:'CUSTOMER',rank:10}]);
  assert.deepEqual(result.levels,[{roleId:'pcc.role.customer',roleKey:'CUSTOMER',id:'pcc.level.customer.loyal',key:'LOYAL',rank:4}]);
  assert.equal(result.version,3);
});

test('effective PCC access fails closed for missing Role definitions',async()=>{
  const service=fixtures({
    roles:[{id:'pcc.role.customer',key:'customer',rank:10}],
    roleAssignments:[{roleId:'pcc.role.missing',status:'ACTIVE',period:{isActive:()=>true}}],
  });
  await assert.rejects(()=>service.getEffectiveAccessProfile('user-1'),/missing or inactive Role/);
});

test('effective PCC access fails closed for Level ownership mismatch',async()=>{
  const service=fixtures({
    roles:[{id:'pcc.role.customer',key:'customer',rank:10}],
    levels:[{id:'pcc.level.seller.active',key:'active',rank:2,roleKey:'seller',roleId:'pcc.role.customer'}],
  });
  await assert.rejects(()=>service.getEffectiveAccessProfile('user-1'),/role-mismatched Level/);
});

test('effective PCC access fails closed when profile and status projection versions diverge',async()=>{
  const service=fixtures();
  service.getAccountControlProfile=async()=>({status:'ACTIVE',version:4});
  await assert.rejects(()=>service.getEffectiveAccessProfile('user-1'),/inconsistent/);
});
