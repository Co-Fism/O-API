import mongoose from 'mongoose';
import { PCCUserRegistrySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserRegistry.schema.ts';
import { PCCUserEventSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserEvent.schema.ts';
import { PCCUserCommandIdempotencySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserCommandIdempotency.schema.ts';
import { PCCUserAccessProfileSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserAccessProfile.schema.ts';
import { PCCPermissionCatalogSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCPermissionCatalog.schema.ts';
import { PCCUserGroupSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserGroup.schema.ts';
import { PCCRoleDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCRoleDefinition.schema.ts';
import { PCCLevelDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCLevelDefinition.schema.ts';
import { PCCDelegationSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCDelegation.schema.ts';
import { PCCAccessPolicySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCAccessPolicy.schema.ts';
import { PCCAccessChangeRequestSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCAccessChangeRequest.schema.ts';

const uri = process.env.MONGO_URI;
if (!uri) throw new Error('MONGO_URI is required. This audit is read-only and never creates or modifies indexes.');

const schemas = [
  PCCUserRegistrySchemaFactory, PCCUserEventSchemaFactory, PCCUserCommandIdempotencySchemaFactory, PCCUserAccessProfileSchemaFactory,
  PCCPermissionCatalogSchemaFactory, PCCUserGroupSchemaFactory, PCCRoleDefinitionSchemaFactory,
  PCCLevelDefinitionSchemaFactory, PCCDelegationSchemaFactory, PCCAccessPolicySchemaFactory,
  PCCAccessChangeRequestSchemaFactory,
];

const normalize = value => JSON.stringify(Object.entries(value).map(([key, direction]) => [key, direction]));
let failed = false;
try {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  const database = mongoose.connection.db;
  const topology = await database.admin().command({ hello: 1 });
  if (!topology.setName && !topology.msg?.includes('isdbgrid')) {
    throw new Error('PCCUsers transactional persistence requires a replica set or sharded cluster.');
  }

  for (const schema of schemas) {
    const collectionName = schema.options.collection;
    const exists = await database.listCollections({ name: collectionName }, { nameOnly: true }).hasNext();
    if (!exists) {
      console.error(`[MISSING_COLLECTION] ${collectionName}`);
      failed = true;
      continue;
    }
    const collection = database.collection(collectionName);
    const actual = await collection.listIndexes().toArray();
    const expected = schema.indexes().filter(([keys]) => !(Object.keys(keys).length === 1 && keys._id === 1));
    for (const [keys, options] of expected) {
      const match = actual.find(index => normalize(index.key) === normalize(keys)
        && Boolean(index.unique) === Boolean(options.unique));
      if (!match) {
        console.error(`[MISSING_INDEX] ${collectionName} ${options.name ?? normalize(keys)}`);
        failed = true;
      }
      if (options.unique) {
        const fields = Object.keys(keys);
        const duplicate = await collection.aggregate([
          { $match: Object.fromEntries(fields.map(field => [field, { $exists: true }])) },
          { $group: { _id: Object.fromEntries(fields.map(field => [field, `$${field}`])), count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $limit: 1 },
        ]).next();
        if (duplicate) {
          console.error(`[DUPLICATE_UNIQUE_KEY] ${collectionName} ${normalize(keys)}`);
          failed = true;
        }
      }
    }
    console.log(`[AUDITED] ${collectionName}: ${expected.length} schema indexes checked`);
  }
} catch (error) {
  console.error('[PCCUSERS_PERSISTENCE_AUDIT_FAILED]', error);
  failed = true;
} finally {
  await mongoose.disconnect();
}
if (failed) process.exitCode = 1;
else console.log('PCCUsers persistence index audit passed.');
