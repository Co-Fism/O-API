# Optional phone number migration

Email OTP registration now creates users without a phone number. The application schema uses partial unique indexes so multiple email-only users can coexist while supplied identifiers remain unique.

## Before deploying

Configure `OTP_HASH_SECRET` as a high-entropy secret (at least 32 random bytes, stored in the deployment secret manager). The implementation falls back to the existing `JWT_SECRET` only when `OTP_HASH_SECRET` is absent; using a dedicated secret is recommended.

## Email delivery with SMTP

For local development, `NOTIFICATION_PROVIDER=mock` keeps the mock notification adapter enabled. Production requires `NOTIFICATION_PROVIDER=smtp` and valid SMTP credentials.

The application uses a generic SMTP transport, so it can work with Gmail or another SMTP relay. For a personal Gmail account:

1. Enable Google 2-Step Verification.
2. Create an App Password for this application from the Google Account security settings.
3. Use the 16-character App Password as `SMTP_PASS`; never use your regular Google password.
4. Use the same Gmail address for `SMTP_USER` and `SMTP_FROM_EMAIL`.

Example Gmail configuration (store real values in the deployment secret manager; do not commit credentials):

| Variable | Value |
| --- | --- |
| `NOTIFICATION_PROVIDER` | `smtp` |
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `587` |
| `SMTP_SECURE` | `false` |
| `SMTP_REQUIRE_TLS` | `true` |
| `SMTP_USER` | Full Gmail address |
| `SMTP_PASS` | Google App Password (16 characters) |
| `SMTP_FROM_EMAIL` | Same Gmail address |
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


## Historical authentication hardening (introduced in v0.22.12)

The authentication hardening introduced in v0.22.12 added request isolation and stronger replay protection. These notes are retained as historical migration context:

- Each OTP request receives a backend-generated UUID requestId.
- OTP state is stored per request in Redis and bound to the intended identifier and delivery channel.
- OTP values are stored as HMAC-SHA256 digests using OTP_HASH_SECRET (a dedicated high-entropy secret is recommended).
- Verification uses an atomic Redis operation and a maximum of five failed attempts per request.
- Password-bearing accounts continue through a backend-generated, short-lived, single-use challengeId after OTP verification.
- Session revocation also clears outstanding login challenges.

The frontend must retain the requestId returned by the OTP request and submit it with the verification request. It must not generate this identifier itself.

## SMTP and deployment notes

The Compose API service loads environment variables from the root .env file via env_file. Within Docker Compose, use mongodb and redis as service hostnames. Keep the actual .env file out of Git and do not copy production secrets into .env.example.

NOTIFICATION_PROVIDER=smtp enables generic SMTP email delivery. NOTIFICATION_PROVIDER=mock is for local development. SMS continues to use the mock notification adapter in this release. For production email deliverability, configure SPF, DKIM, and DMARC on the sending domain; SMTP acceptance alone does not guarantee inbox placement.
