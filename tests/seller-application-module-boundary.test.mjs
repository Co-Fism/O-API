import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');

test('UserModule contains no SellerApplication runtime registration or source directory', () => {
  const userModule = read('src/Modules/User/User.module.ts');
  assert.doesNotMatch(userModule, /SellerApplication|SellerDocument|SELLER_DOCUMENT_MALWARE_SCANNER/);
  assert.equal(existsSync('src/Modules/User/SellerApplication'), false);
});

test('AppModule does not activate the dormant SellerApplication module', () => {
  const appModule = read('src/app.module.ts');
  assert.doesNotMatch(appModule, /SellerApplicationModule/);
});

test('SellerApplication owns its module and has no direct User or PCCUsers implementation imports', () => {
  const moduleSource = read('src/Modules/SellerApplication/SellerApplication.module.ts');
  const serviceSource = read('src/Modules/SellerApplication/Application/Services/SellerApplication.service.ts');
  const controllerSource = read('src/Modules/SellerApplication/Application/Controllers/SellerApplication.controller.ts');
  const documentsController = read('src/Modules/SellerApplication/Application/Controllers/SellerApplicationDocuments.controller.ts');

  assert.match(moduleSource, /class SellerApplicationModule/);
  assert.match(moduleSource, /PCCSellerApplicationModule/);
  assert.match(moduleSource, /registerUserGateway/);
  assert.doesNotMatch(moduleSource, /UserModule|PCCUsersModule|UserSchema|PCCUsersService/);

  for (const source of [serviceSource, controllerSource, documentsController]) {
    assert.doesNotMatch(source, /from\s+['"][^'"]*(?:\/User\/|PCCUsers)/);
  }
  assert.match(serviceSource, /SELLER_APPLICATION_USER_GATEWAY/);
});

test('SellerApplication activation remains fail-closed until the official User Gateway exists', () => {
  const serviceSource = read('src/Modules/SellerApplication/Application/Services/SellerApplication.service.ts');
  assert.match(serviceSource, /Seller activation is disabled until the official User Gateway is implemented/);
  assert.match(serviceSource, /async reconcileStaleActivations\(\): Promise<void>\s*\{\s*return;/);
});

test('PCCUsers has no SellerApplication-specific provisioning workflow or authority capability', () => {
  const paths = [
    'src/Modules/PlatformControlCenter/Users/PCCUsers/PCCUsers.module.ts',
    'src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.ts',
    'src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Entities/PCCUsers.entities.ts',
    'src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.ts',
  ];
  for (const path of paths) {
    assert.doesNotMatch(read(path), /ProvisionSellerAccessUseCase|provisionSellerAccessFromApprovedApplication|assignSellerRoleFromApprovedApplication|mayProvisionSellerRole/);
  }
  assert.equal(existsSync('src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/ProvisionSellerAccess.use-case.ts'), false);
});

test('PCCSellerApplication owns the verification policy source', () => {
  assert.equal(existsSync('src/Modules/SellerApplication/PCCSellerApplication/PCCSellerApplication.module.ts'), true);
  assert.equal(existsSync('src/Modules/SellerApplication/PCCSellerApplication/Domain/Policies/SellerApplicationVerification.policy.ts'), true);
  assert.equal(existsSync('src/Modules/SellerApplication/Domain/Policies/SellerApplicationVerification.policy.ts'), false);
});

test('User identity module has no SellerApplication activation or promotion use cases', () => {
  const userService = read('src/Modules/User/Application/Services/User.service.ts');
  const userEntity = read('src/Modules/User/Domain/Entities/User.entity.ts');
  assert.doesNotMatch(userService, /validateSellerActivationCredentials|completeSellerActivationFromApprovedApplication/);
  assert.doesNotMatch(userEntity, /promoteToSellerFromApprovedApplication/);
});
