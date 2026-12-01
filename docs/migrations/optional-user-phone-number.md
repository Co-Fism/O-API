# Optional phone number migration

Email OTP registration now creates users without a phone number. The application schema uses partial unique indexes so multiple email-only users can coexist while supplied identifiers remain unique.

## Before deploying

Configure `OTP_HASH_SECRET` as a high-entropy secret (at least 32 random bytes, stored in the deployment secret manager). The implementation falls back to the existing `JWT_SECRET` only when `OTP_HASH_SECRET` is absent; using a dedicated secret is recommended.

## Email delivery with Brevo SMTP

For local development, `NOTIFICATION_PROVIDER=mock` keeps the mock notification adapter enabled. Production startup rejects this setting and requires `NOTIFICATION_PROVIDER=brevo-smtp`.

Create a Brevo account, verify the sender/domain you intend to use, and generate SMTP credentials from the Brevo SMTP settings page. Use the SMTP login and SMTP key shown by Brevo; the SMTP key is not the Brevo API key.

Configure these environment variables in the deployment secret manager (do not commit real credentials):

| Variable | Value |
| --- | --- |
| `NOTIFICATION_PROVIDER` | `brevo-smtp` |
| `SMTP_HOST` | `smtp-relay.brevo.com` |
| `SMTP_PORT` | `587` |
| `SMTP_SECURE` | `false` |
| `SMTP_REQUIRE_TLS` | `true` |
| `SMTP_USER` | Brevo SMTP login |
| `SMTP_PASS` | Brevo SMTP key |
| `SMTP_FROM_EMAIL` | Verified sender email address |
| `SMTP_FROM_NAME` | Sender display name, e.g. `O-API` |

Port 587 uses STARTTLS. Port 465 can be used with `SMTP_SECURE=true`. The transport enforces TLS 1.2 or newer and uses bounded connection, greeting, and socket timeouts. Never log SMTP credentials or OTP/message content.

After setting the variables, restart the API and test the email OTP and email-ownership verification flows using an inbox you control. A failed SMTP send is propagated by the strict notification methods and the corresponding OTP request is not accepted as successfully delivered.

The current adapter only replaces email delivery. SMS continues to use the existing mock adapter until a real SMS provider is configured.

## MongoDB migration

Back up the `users` collection and inspect existing indexes:

```javascript
db.users.getIndexes()
```

The previous schema declared unique indexes for `username`, `email`, and `phoneNumber`. MongoDB keeps existing indexes after an application schema change, so the old non-partial indexes must be replaced during a controlled migration.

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
