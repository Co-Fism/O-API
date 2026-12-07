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
if (!uri) throw new Error('MONGO_URI is required for the isolated CI index preparation step.');
const schemas = [
  PCCUserRegistrySchemaFactory, PCCUserEventSchemaFactory, PCCUserCommandIdempotencySchemaFactory, PCCUserAccessProfileSchemaFactory,
  PCCPermissionCatalogSchemaFactory, PCCUserGroupSchemaFactory, PCCRoleDefinitionSchemaFactory,
  PCCLevelDefinitionSchemaFactory, PCCDelegationSchemaFactory, PCCAccessPolicySchemaFactory,
  PCCAccessChangeRequestSchemaFactory,
];
try {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  for (const schema of schemas) {
    const modelName = schema.options.collection;
    await mongoose.connection.model(modelName, schema).init();
    console.log(`[INDEXES_READY] ${modelName}`);
  }
} finally {
  await mongoose.disconnect();
}
