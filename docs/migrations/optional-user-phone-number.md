# Optional phone number migration

Email OTP registration now creates users without a phone number. The application schema uses partial unique indexes so multiple email-only users can coexist while supplied identifiers remain unique.

## Before deploying

Configure `OTP_HASH_SECRET` as a high-entropy secret (at least 32 random bytes, stored in the deployment secret manager). The implementation falls back to the existing `JWT_SECRET` only when `OTP_HASH_SECRET` is absent; using a dedicated secret is recommended.


Back up the `users` collection and inspect existing indexes:

```javascript
db.users.getIndexes()
```

The previous schema declared unique indexes for `username`, `email`, and `phoneNumber`. MongoDB keeps existing indexes after an application schema change, so the old non-partial indexes must be replaced during a controlled migration.

## Migration

Run during a maintenance window, after confirming the actual index names with `getIndexes()`:

```javascript
for (const name of ["username_1", "email_1", "phoneNumber_1"]) {
  if (db.users.getIndexes().some(index => index.name === name)) {
    db.users.dropIndex(name);
  }
}

db.users.createIndex(
  { username: 1 },
  { name: "username_1", unique: true, partialFilterExpression: { username: { $type: "string" } } }
);

db.users.createIndex(
  { email: 1 },
  { name: "email_1", unique: true, partialFilterExpression: { email: { $type: "string" } } }
);

db.users.createIndex(
  { phoneNumber: 1 },
  { name: "phoneNumber_1", unique: true, partialFilterExpression: { phoneNumber: { $type: "string" } } }
);
```

If your deployment uses different index names, substitute the names reported by `getIndexes()`. Check for duplicate non-empty values before creating the unique indexes.

## Compatibility

- Existing users with phone numbers remain supported.
- Email-only users persist `phoneNumber: null`/missing and are excluded from the phone unique index.
- API user responses now return `phoneNumber: null` when no phone is registered.
- Consumers of `UserRegisteredEvent` must treat `phonenumber` as nullable; the notification handler skips SMS when it is absent.

Do not rely on Mongoose `autoIndex` to remove old indexes. Apply and verify this migration explicitly before deploying the new application version.
