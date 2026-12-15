# Address country policy files

Address country behavior is deployment configuration owned by the Address module. It is not accepted from API requests and this implementation has no PCC dependency.

## Files and activation

Place one policy JSON file per ISO alpha-2 country code in `config/address-countries/`. Place optional, independently versioned geography files in `config/address-geography/`:

- `IR.json` is the Iran-first default and includes the bundled Iranian province/city catalog.
- `DE.json` is the second country-policy example. It demonstrates German postal-code and phone normalization; province/city are accepted as localized values until a separately sourced German geography catalog is added.
- Additional files use the uppercase country code, for example `DE.json`.
- A policy is enabled unless `enabled: false` is set.
- Set `ADDRESS_DEFAULT_COUNTRY_CODE=DE` to switch the default to an enabled country.
- Set `ADDRESS_COUNTRY_POLICY_DIR` to use another policy directory (absolute paths are recommended).
- Set `ADDRESS_GEOGRAPHY_DIR` to use another geography directory (absolute paths are recommended).
- Restart the API process after changing a file or environment option. Loading is atomic at process startup; invalid JSON, a filename mismatch, an invalid policy, an empty directory, or a disabled default prevents startup instead of silently falling back.

No API route accepts or mutates country policy configuration. Adding a valid enabled country file and changing only `ADDRESS_DEFAULT_COUNTRY_CODE` is sufficient to switch the default.

## Policy fields

Each file has a monotonically versioned policy identifier, an `enabled` flag, postal-code requirements/format/length/normalization, phone normalization mode, language/locale/direction and address rendering order, Unicode/digit/whitespace normalization, per-field rules, and an optional reference to a separate versioned geography dataset. The policy JSON uses `geographyFile: "IR.json"`; the corresponding file in `config/address-geography/` contains `countryCode`, `datasetVersion`, and the geography payload.

The `fields` object is the authoritative per-field contract when a field is listed. Supported keys are `senderFullName`, `senderPhone`, `recipientFullName`, `recipientPhone`, `province`, `city`, `district`, `region`, `addressLine`, `street`, `alley`, `plaque`, `unit`, `buildingName`, `deliveryInstructions`, and `postalCode`. Every rule declares `required`; it may also declare `minLength`, `maxLength`, `regex`, and `flags`. Regex patterns are compiled at policy load time, limited to 256 characters, disallow backreferences/lookarounds and quantified groups containing nested quantifiers or alternation, and cannot be supplied by an API request. This keeps validation data-driven without allowing executable policy code or unbounded regular expressions. `requiredAdministrativeAreas`, `requiredDetails`, and `postalCode.required` remain supported for older policy files, but a matching `fields` entry takes precedence.

Sender full name and sender phone are mandatory in every policy that uses the dynamic `fields` contract, alongside the structural `province`, `city`, and `addressLine` fields. Recipient name and phone requiredness is independently configurable: when a recipient field is optional and omitted, Address uses the corresponding canonical buyer value; when both recipient fields are omitted, the recipient is treated as the buyer. Sender values are sourced from the authenticated User account, never from Address request fields. If the account holder needs to choose or correct the name, call `PATCH /users/me/full-name` with `{ "fullName": "..." }`; User persists the canonical name, revokes previous sessions, and returns a replacement `accessToken`. Use that replacement token for the subsequent Address create request. Address snapshots the canonical User name and account phone; it does not mutate User itself. Account phones stored in E.164 are portable across destination countries. Legacy national-format phone values are normalized using the active default country policy, so accounts intended for cross-border delivery should store an E.164 number.

Phone modes are constrained data values, not executable expressions:

- `E164`: accepts international E.164 numbers only.
- `NATIONAL_OR_E164`: accepts configured national digits or E.164, converts national digits using the configured calling code and optional trunk prefix.
- `IR_MOBILE_OR_E164`: compatibility alias for the national-number mode.

For example, a Germany policy can use `mode: "NATIONAL_OR_E164"`, `countryCallingCode: "+49"`, `nationalPrefix: "0"`, and a configured national length range. No per-country code branch is required.

The geography catalog uses stable IDs and localized names. Set `geography.enforceCatalog=true` when the catalog is complete enough to reject unknown province/city identifiers. The registry validates unique province and city IDs and, when source metadata is present, checks its record counts against the actual loaded catalog.

## Bundled Iran geography

The bundled `config/address-geography/IR.json` contains 31 provinces and 1,455 city records, nested under their province. The country policy references it through `geographyFile`. The dataset version is independent from the address-rule `policyVersion`; IDs are stable source-derived strings, not labels. The catalog is enforced for province/city selection. Replacing a geography file requires a deliberate dataset-version increase and does not rewrite existing address snapshots.

The data is derived from `masterking32/iran-states-cities-districts`, file `data_full_with_villages.json`, pinned to commit `ef80f5bab604ece1cb5fa35da4d2f169f79f2ead`. The upstream repository states that its location data is fetched from the Iranian Post website and publishes the repository under MIT. This is a pinned upstream snapshot (last upstream commit: 2025-01-17), not a live feed or a legal authority. Its MIT attribution and license text are recorded in `THIRD_PARTY_NOTICES.md`. Refresh the JSON deliberately when a newer approved source is available; runtime never calls the upstream service.

## Observability and future PCC boundary

Startup logs contain country code, policy version, SHA-256 of each policy and geography file, dataset version, filename, active default, and enabled country codes. They never contain address, recipient, buyer, or phone values.

The in-memory registry exposes metadata-only lifecycle events for policy registration, default-country changes, and disabling a policy. Runtime file changes are not watched: deployments activate a new version by restarting the process. A future PCC integration can replace the file loader with a durable policy source and owner authorization/approval/audit adapter while continuing to provide the same registry contract. The Address domain does not implement its own settings UI, owner management, approval workflow, or policy database.
