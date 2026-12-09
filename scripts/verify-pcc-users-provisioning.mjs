import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';

import { PCCUsersService } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCUsers.service.ts';
import { MongoPCCUserProvisioningRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUserProvisioning.repository.ts';
import { PCCUserRegistrySchema, PCCUserRegistrySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserRegistry.schema.ts';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserEvent.schema.ts';
import { PCCUserCommandIdempotencySchema, PCCUserCommandIdempotencySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserCommandIdempotency.schema.ts';
import { PCCUserAccessProfileSchema, PCCUserAccessProfileSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserAccessProfile.schema.ts';
import { AccountControlStatus } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.ts';

const uri = process.env.PCC_USERS_MONGO_URI ?? process.env.MONGO_URI;
if (!uri) throw new Error('Set PCC_USERS_MONGO_URI (or MONGO_URI) to the local PCCUsers database.');

const parsed = new URL(uri);
const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
const isPrimaryLocalDatabase = parsed.port === '27018' && databaseName === 'shop_db';
const isIsolatedPhase3TestDatabase = parsed.port === '27117' && databaseName === 'pccusers_phase3_test';
if (!['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname) || (!isPrimaryLocalDatabase && !isIsolatedPhase3TestDatabase)) {
  throw new Error('Safety stop: use local 127.0.0.1:27018/shop_db or the isolated 127.0.0.1:27117/pccusers_phase3_test replica set. No database is modified.');
}

const connection = await mongoose.createConnection(uri, {
  serverSelectionTimeoutMS: 10_000,
  readPreference: 'primary',
}).asPromise();

try {
  const Registry = connection.model(PCCUserRegistrySchema.name, PCCUserRegistrySchemaFactory);
  const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
  const Idempotency = connection.model(PCCUserCommandIdempotencySchema.name, PCCUserCommandIdempotencySchemaFactory);
  const Profiles = connection.model(PCCUserAccessProfileSchema.name, PCCUserAccessProfileSchemaFactory);
  await Promise.all([Registry.init(), Events.init(), Idempotency.init(), Profiles.init()]);

  const repository = new MongoPCCUserProvisioningRepository(Registry, Events, Idempotency, Profiles);
  const service = new PCCUsersService(repository);
  const suffix = randomUUID();
  const userId = `local-pccusers-verify-${suffix}`;
  const actorId = 'local-verification-owner';
  const idempotencyKey = `local-pccusers-register-${suffix}`;

  const registered = await service.registerUser(userId, AccountControlStatus.DISABLED, actorId, idempotencyKey);
  assert.equal(registered.userId, userId);
  assert.equal(registered.provisioningState, 'REGISTERED');

  const found = await service.findByUserId(userId);
  assert.deepEqual(found, registered);

  const replayed = await service.registerUser(userId, AccountControlStatus.DISABLED, actorId, idempotencyKey);
  assert.deepEqual(replayed, registered);

  await assert.rejects(
    () => service.registerUser(userId, AccountControlStatus.DISABLED, 'different-verification-actor', idempotencyKey),
    error => error?.code === 'PCC_USERS_IDEMPOTENCY_CONFLICT',
  );

  const profile = await Profiles.findOne({ userId }).lean();
  assert.equal(profile.status, AccountControlStatus.DISABLED);
  const profileEventCount = await Events.countDocuments({ aggregateType: 'USER_ACCESS_PROFILE', aggregateId: userId, eventType: 'pcc.users.user-access-profile.created' });
  const [registryCount, eventCount, receiptCount] = await Promise.all([
    Registry.countDocuments({ userId }),
    Events.countDocuments({
      eventId: registered.lastEventId,
      aggregateType: 'USER_REGISTRY',
      aggregateId: userId,
      eventType: 'PCC_USER_REGISTERED',
    }),
    Idempotency.countDocuments({
      commandName: 'PCC_USER_REGISTER',
      idempotencyKey,
    }),
  ]);

  assert.equal(registryCount, 1, 'exactly one registry record must exist');
  assert.equal(eventCount, 1, 'exactly one registration outbox event must exist');
  assert.equal(receiptCount, 1, 'exactly one idempotency receipt must exist');
  assert.equal(profileEventCount, 1, 'exactly one access-profile creation event must exist');

  console.log(`[PROVISIONING_VERIFIED] userId=${userId}`);
  console.log('[PROVISIONING_VERIFIED] application service -> Mongo repository -> registry + access profile + outbox + idempotency committed');
  console.log('[IDEMPOTENCY_VERIFIED] replay returned the original result; changed actor was rejected');
  console.log('[COUNTS] registry=1 access-profile=1 registry-event=1 profile-event=1 receipt=1');
  console.log('[NOTE] Test identity and its event/receipt are intentionally retained; no cleanup or database drop was performed.');
} finally {
  await connection.close();
}
