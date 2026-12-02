import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const nodeEnv = process.env.NODE_ENV ?? 'development';

if (nodeEnv !== 'development') {
    console.log(`[dev-seed] Skipped (NODE_ENV=${nodeEnv}).`);
    process.exit(0);
}

const mongoUri = process.env.MONGO_URI;
const plainPassword = process.env.DEV_SEED_PASSWORD;

if (!mongoUri) {
    throw new Error('[dev-seed] MONGO_URI is required in development.');
}
if (!plainPassword || plainPassword.length < 12 ||
    !/[a-z]/.test(plainPassword) || !/[A-Z]/.test(plainPassword) ||
    !/[0-9]/.test(plainPassword) || !/[^A-Za-z0-9]/.test(plainPassword)) {
    throw new Error('[dev-seed] Set DEV_SEED_PASSWORD to a 12+ character password containing upper/lowercase letters, a number, and a symbol.');
}

const seedUsers = [
    { username: 'dev_user', fullName: 'Development User', role: 'USER' },
    { username: 'dev_customer', fullName: 'Development Customer', role: 'CUSTOMER', customerLevel: 'NORMAL' },
    { username: 'dev_seller', fullName: 'Development Seller', role: 'SELLER', sellerLevel: 'NEW' },
    { username: 'dev_admin', fullName: 'Development Admin', role: 'ADMIN', adminLevel: 'STANDARD' },
    { username: 'dev_support', fullName: 'Development Support', role: 'SUPPORT' },
    { username: 'dev_bot', fullName: 'Development Bot', role: 'BOT' },
];

async function connectWithRetry() {
    const maxAttempts = 30;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 3000 });
            return;
        } catch (error) {
            if (attempt === maxAttempts) throw error;
            console.warn(`[dev-seed] MongoDB not ready (attempt ${attempt}/${maxAttempts}); retrying in 2s.`);
            await new Promise((resolve) => setTimeout(resolve, 2000));
        }
    }
}

try {
    await connectWithRetry();
    const database = mongoose.connection.db;
    const usersCollectionExists = await database.listCollections({ name: 'users' }, { nameOnly: true }).hasNext();
    if (!usersCollectionExists) {
        await database.createCollection('users');
    }
    const users = database.collection('users');

    // MongoDB does not replace legacy indexes when the Mongoose schema changes.
    // Keep the development database aligned with User.schema.ts so multiple
    // users without optional identifiers (email/phoneNumber) can coexist.
    const optionalUniqueIndexes = [
        { field: 'username', name: 'username_1' },
        { field: 'email', name: 'email_1' },
        { field: 'phoneNumber', name: 'phoneNumber_1' },
    ];

    const existingIndexes = await users.indexes();
    for (const { field, name } of optionalUniqueIndexes) {
        const existing = existingIndexes.find((index) =>
            index.name === name || (Object.keys(index.key ?? {}).length === 1 && index.key[field] === 1),
        );

        const hasExpectedPartialFilter =
            existing?.unique === true &&
            existing.partialFilterExpression?.[field]?.$type === 'string';

        if (existing && !hasExpectedPartialFilter) {
            console.warn(`[dev-seed] Replacing legacy unique index: ${existing.name}`);
            await users.dropIndex(existing.name);
        }

        if (!hasExpectedPartialFilter) {
            await users.createIndex(
                { [field]: 1 },
                {
                    name,
                    unique: true,
                    partialFilterExpression: { [field]: { $type: 'string' } },
                },
            );
            console.log(`[dev-seed] Ensured partial unique index: ${name}`);
        }
    }
    const passwordHash = await bcrypt.hash(plainPassword, 8);
    let created = 0;
    let existing = 0;

    for (const user of seedUsers) {
        const result = await users.updateOne(
            { username: user.username },
            {
                $setOnInsert: {
                    ...user,
                    password: passwordHash,
                    status: 'ACTIVE',
                    createdAt: new Date(),
                    updatedAt: new Date(),
                },
            },
            { upsert: true },
        );

        if (result.upsertedCount === 1) {
            created += 1;
            console.log(`[dev-seed] Created ${user.role} account: ${user.username}`);
        } else {
            const existingUser = await users.findOne({ username: user.username }, { projection: { role: 1 } });
            if (existingUser?.role !== user.role) {
                throw new Error(`[dev-seed] Username collision for ${user.username}; expected role ${user.role}.`);
            }
            existing += 1;
            console.log(`[dev-seed] Kept existing ${user.role} account: ${user.username}`);
        }
    }

    console.log(`[dev-seed] Finished. Created: ${created}, already present: ${existing}.`);
} finally {
    await mongoose.disconnect();
}
