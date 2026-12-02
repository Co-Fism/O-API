# Seller Application Private Documents

Seller identity documents are stored separately from MongoDB and are never written under the public uploads directory.

## Storage security

- AES-256-GCM authenticated encryption is applied before writing each file.
- Random UUID storage keys are used; original filenames are metadata only.
- Files are written with owner-only permissions (directory 0700, files 0600).
- The storage directory is rejected if it resolves inside `public/`.
- Download routes require an authenticated applicant or an ADMIN/DEVELOPER reviewer.
- Responses use `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
- Uploads are limited to one file, 10 MiB, and PDF/JPEG/PNG/WebP. MIME type and file signature are both checked.
- The applicant may remove uploaded files while the application is a draft, awaiting contact verification, or returned for changes.
- When an application is rejected, its document references are removed and encrypted files are deleted.

## Required environment

Set a stable, secret 32-byte key (64 hex characters):

```bash
openssl rand -hex 32
```

Configure:

```env
PRIVATE_SELLER_DOCUMENT_KEY=<64-hex-character-secret>
PRIVATE_SELLER_DOCUMENT_DIR=/var/lib/o-api/private/seller-applications
```

Use a persistent private volume in Docker/production. All API replicas that serve these routes must use the same key and shared storage volume. Back up the key separately from the encrypted files; losing it makes documents unrecoverable. Never commit the real key.

## API

- `POST /users/me/seller-applications/:applicationId/documents` — multipart field `file`
- `GET /users/me/seller-applications/:applicationId/documents/:documentId` — applicant download
- `DELETE /users/me/seller-applications/:applicationId/documents/:documentId` — applicant removal
- `GET /users/admin/seller-applications/:applicationId/documents/:documentId` — ADMIN/DEVELOPER download for review

Support conversation endpoints and message persistence have been removed for now. Application decisions and audit history remain.
