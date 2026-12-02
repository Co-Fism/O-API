/**
 * One-time, idempotent migration for optional unique User identity fields.
 *
 * Run against the target database during a quiet/maintenance window:
 *   MONGO_URI="..." pnpm run migrate:user-optional-indexes
 *
 * This migration removes legacy null values and replaces ordinary unique
 * indexes with partial unique indexes that apply only to string values.
 */
import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;

if (!uri) {
  throw new Error('MONGO_URI must be configured before running this migration.');
}

const fields = ['username', 'email', 'phoneNumber'];
const collectionName = 'users';

function hasExpectedPartialFilter(index, field) {
  return (
    index.unique === true &&
    index.partialFilterExpression?.[field]?.$type === 'string'
  );
}

async function assertNoDuplicateStrings(collection, field) {
  const duplicates = await collection
    .aggregate([
      {
        $match: {
          $expr: {
            $eq: [{ $type: `$${field}` }, 'string'],
          },
        },
      },
      {
        $group: {
          _id: `$${field}`,
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: 10 },
    ])
    .toArray();

  if (duplicates.length > 0) {
    throw new Error(
      `Cannot create unique ${field} index: duplicate string values exist: ${JSON.stringify(duplicates)}`,
    );
  }
}

async function migrateField(collection, field) {
  await assertNoDuplicateStrings(collection, field);

  const indexes = await collection.listIndexes().toArray();
  const fieldIndexes = indexes.filter(
    (index) =>
      index.key?.[field] === 1 &&
      Object.keys(index.key).length === 1,
  );

  const correctIndex = fieldIndexes.find((index) =>
    hasExpectedPartialFilter(index, field),
  );

  for (const index of fieldIndexes) {
    if (index.name === '_id_') continue;
    if (index.name === correctIndex?.name) continue;

    console.log(`Dropping legacy index ${index.name} for ${field}`);
    await collection.dropIndex(index.name);
  }

  const cleanup = await collection.updateMany(
    { [field]: null },
    { $unset: { [field]: '' } },
  );

  if (cleanup.modifiedCount > 0) {
    console.log(
      `Removed ${cleanup.modifiedCount} explicit null ${field} values`,
    );
  }

  if (!correctIndex) {
    await collection.createIndex(
      { [field]: 1 },
      {
        unique: true,
        partialFilterExpression: {
          [field]: { $type: 'string' },
        },
        name: `${field}_1`,
      },
    );
  }

  console.log(`Verified partial unique index for ${field}`);
}

try {
  await mongoose.connect(uri);
  const collection = mongoose.connection.db.collection(collectionName);

  for (const field of fields) {
    await migrateField(collection, field);
  }

  console.log('User optional unique index migration completed.');
} catch (error) {
  console.error('User optional unique index migration failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
