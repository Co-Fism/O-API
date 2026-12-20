# Address country policy files

Address country behavior is deployment configuration owned by the Address module. It is not accepted from API requests and this implementation has no PCC dependency.

## Files and activation

Place one JSON file per ISO alpha-2 country code in `config/address-countries/`:

- `IR.json` is the Iran-first default.
- Additional files use the uppercase country code, for example `DE.json`.
- A policy is enabled unless `enabled: false` is set.
- Set `ADDRESS_DEFAULT_COUNTRY_CODE=DE` to switch the default to an enabled country.
- Set `ADDRESS_COUNTRY_POLICY_DIR` to use another policy directory (absolute paths are recommended).
- Set `ADDRESS_COUNTRY_GEOGRAPHY_DIR` to use another geography dataset directory (absolute paths are recommended).
- `IR.json` references `config/address-geography/IR.json`; policy and geography files are loaded separately.
- Restart the API process after changing a file or environment option. Loading is atomic at process startup; invalid JSON, a filename mismatch, an invalid policy, an empty directory, or a disabled default prevents startup instead of silently falling back.

No API route accepts or mutates country policy configuration. Adding a valid enabled country file and changing only `ADDRESS_DEFAULT_COUNTRY_CODE` is sufficient to switch the default.

## Policy fields

Each policy file has a monotonically versioned policy identifier, an `enabled` flag, postal-code requirements/format/length/normalization, phone normalization mode, language/locale/direction and address rendering order, Unicode/digit/whitespace normalization, and a `fields` map. Each `fields.<name>` rule defines `required`, `type`, optional `minLength`/`maxLength`, a country-specific `pattern` and `flags`, and field normalization options. This is the source of truth for whether sender name, sender phone, recipient name/phone, address line, postal code, province, city, and other address components are mandatory or optional.

When a field has an explicit `fields.<name>` rule, it overrides the legacy `requiredAdministrativeAreas` and `requiredDetails` lists. Postal-code field rules must stay consistent with the legacy `postalCode.required/minLength/maxLength` tuple. The current Address aggregate keeps `label` and `addressLine` as structural required fields, and sender full name/phone are always required. If `geography.enforceCatalog=true`, both province and city must be required and present. Recipient full name and phone can be independently optional; when omitted and the active policy permits omission, Address copies the missing value from the authenticated buyer identity.

Phone modes are constrained data values, not executable expressions:

- `E164`: accepts international E.164 numbers only.
- `NATIONAL_OR_E164`: accepts configured national digits or E.164, converts national digits using the configured calling code and optional trunk prefix.
- `IR_MOBILE_OR_E164`: compatibility alias for the national-number mode.

For example, a Germany policy can use `mode: "NATIONAL_OR_E164"`, `countryCallingCode: "+49"`, `nationalPrefix: "0"`, and a configured national length range. No per-country code branch is required.

The geography catalog is stored separately under `config/address-geography/<CC>.json`, with `countryCode`, `datasetVersion`, and `provinces`. A policy references it using `geography.datasetFile`. The loader checks the filename, country code, dataset version, file size, and resolved path before handing the catalog to the Domain policy. The catalog uses stable IDs and localized names. Set `geography.enforceCatalog=true` when the catalog is complete enough to reject unknown province/city identifiers. The registry validates unique province and city IDs and, when source metadata is present, checks its record counts against the actual loaded catalog. Province and city may be omitted by a country policy unless required or required by an enforced catalog.

## Field validation and regular expressions

Example field rule:

```json
{
  "senderFullName": {
    "required": true,
    "type": "NAME",
    "minLength": 3,
    "maxLength": 100,
    "pattern": "^[\\\\p{L}\\\\p{M}][\\\\p{L}\\\\p{M}\\\\s.'’\\\\-]{1,99}$",
    "flags": "u",
    "normalize": { "trim": true, "collapseWhitespace": true, "unicodeForm": "NFC" }
  }
}
```

Regex patterns are compiled from trusted deployment JSON, never from API input. The loader bounds pattern length and allows only `i`/`u` flags; backreferences, lookarounds, and nested quantified groups are rejected to reduce ReDoS risk. Structured field types `PHONE`, `POSTAL_CODE`, and `ALPHANUMERIC` require an explicit pattern. The field regex is evaluated after the configured normalization step.

## Bundled Iran geography

The separate `config/address-geography/IR.json` contains 31 provinces and 1,455 city records, nested under their province. IDs are stable source-derived strings, not labels. The catalog is enforced for province/city selection.

The data is derived from `masterking32/iran-states-cities-districts`, file `data_full_with_villages.json`, pinned to commit `ef80f5bab604ece1cb5fa35da4d2f169f79f2ead`. The upstream repository states that its location data is fetched from the Iranian Post website and publishes the repository under MIT. This is a pinned upstream snapshot (last upstream commit: 2025-01-17), not a live feed or a legal authority. Its MIT attribution and license text are recorded in `THIRD_PARTY_NOTICES.md`. Refresh the JSON deliberately when a newer approved source is available; runtime never calls the upstream service.

## Observability and future PCC boundary

Startup logs contain country code, policy version, SHA-256 of each policy file, filename, active default, and enabled country codes. They never contain address, recipient, buyer, or phone values.

The in-memory registry exposes metadata-only lifecycle events for policy registration, default-country changes, and disabling a policy. Runtime file changes are not watched: deployments activate a new version by restarting the process.

Runtime registry mutations are asynchronous and serialized. The registry permits one lifecycle observer, and the Address Infrastructure observer appends `Address.CountryPolicyLifecycleChanged@v1` to the shared Outbox and append-only Audit ledger in the same majority-acknowledged MongoDB transaction. The event uses permanent retention and contains only change type, ISO country code, policy version, and active default country; it never includes address, recipient, buyer, or phone data. A failed session start or Outbox/Audit append rejects the mutation and restores the previous in-memory registry state. There is no fire-and-forget audit path.

The JSON files remain the deployment source of truth. Runtime registry mutations do not rewrite policy files or survive a process restart; no public API exposes them. A future PCC integration must provide a durable policy source plus owner authorization/approval before exposing persistent runtime policy administration, while retaining the same registry contract. The Address domain does not implement its own settings UI, owner management, approval workflow, or policy database.

## Address create idempotency and uncertain responses

Every `POST /addresses/v2` request must include a client-generated UUID in the `Idempotency-Key` header. The client must reuse the exact same key and payload when retrying a request whose outcome is unknown. A new logical create uses a new key.

The Address aggregate stores the request key and a SHA-256 fingerprint of the canonical request in the same MongoDB transaction as the aggregate and EventAudit append. A partial unique index on `(ownerUserId, creationRequestId)` makes retries and concurrent duplicate submissions converge on one aggregate while leaving pre-existing aggregate documents without request metadata valid. The fingerprint contains no raw PII; the key is owner-scoped.

- Same owner + same key + same payload: return the previously committed aggregate; do not call User again, create another aggregate, or append another domain event.
- Same owner + same key + different payload: return HTTP 409 with `ADDRESS_IDEMPOTENCY_KEY_REUSED`; no mutation occurs.
- Different owners may independently use the same UUID.
- A lost HTTP response after Mongo commit is reconciled by retrying with the same key. The server reads the durable receipt and returns the existing aggregate.
- If the User profile was completed and its old sessions revoked but the response containing the replacement token was lost, the client must first authenticate again through the supported OTP flow, then retry with the same key. The receipt lookup does not issue or persist access tokens.
- If a concurrent write or database response cannot be reconciled, return `ADDRESS_CREATE_OUTCOME_INDETERMINATE` and instruct the client to retry with the same key. Never generate a new key for an uncertain request.

The receipt and aggregate are committed atomically. The generic Redis idempotency cache is deliberately not used for this path because caching a response could persist a replacement access token and would not be atomic with the MongoDB aggregate/EventAudit transaction.

## Sender identity and User integration

The sender is the authenticated account holder, not a free-form address field. Address requires the User account phone. If the User profile already has a real full name, that value is authoritative and a conflicting client-supplied name is rejected. OTP-created accounts whose full name is the `New User` placeholder must submit `senderFullName`; Address passes it to UserService. User persists the full name, revokes prior sessions/login challenges, and issues a fresh access token. The create-address response includes `accessToken` only when this profile-completion transition occurred. If the profile was completed but address persistence subsequently fails, the error response carries `ADDRESS_PROFILE_COMPLETED_RETRY_REQUIRED` and the new token so the client can retry without being stranded on a revoked token. Address never creates or signs JWTs itself.

International account phone numbers are represented canonically as E.164 values. Iranian national forms are normalized to `+98...` by the User phone value object; repository lookup also checks the legacy national aliases so existing accounts remain discoverable during the transition. If legacy aliases resolve to more than one account, lookup fails closed instead of selecting an arbitrary identity.

A real account full name is authoritative for Address sender identity. A client cannot override it during address creation. OTP-created accounts whose name is the `New User` placeholder may supply `senderFullName` in the address-create request; User persists it, revokes prior sessions/login challenges, and returns a replacement access token. Existing account full-name changes use `PATCH /users/me/full-name`, which performs the same session revocation and token replacement. The generic `PATCH /users/me` profile endpoint cannot mutate the canonical full name.
