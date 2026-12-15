# Address country policy files

Address country behavior is deployment configuration owned by the Address module. It is not accepted from API requests and this implementation has no PCC dependency.

## Files and activation

Place one JSON file per ISO alpha-2 country code in `config/address-countries/`:

- `IR.json` is the Iran-first default.
- Additional files use the uppercase country code, for example `DE.json`.
- Set `enabled: true` to make a country selectable. A disabled policy file is not registered.
- Set `ADDRESS_DEFAULT_COUNTRY_CODE=DE` to switch the default to an enabled country.
- Set `ADDRESS_COUNTRY_POLICY_DIR` to use another absolute directory.
- Restart the API process after changing a file or environment option. Loading is atomic at process startup; invalid JSON, a filename mismatch, an invalid policy, an empty directory, or a disabled default prevents startup instead of silently falling back.

No API route accepts or mutates country policy configuration.

## Policy fields

Each file has a monotonically increasing `policyVersion`, an `enabled` flag, postal-code requirements and format, phone normalization mode, language/locale/direction and address rendering order, Unicode/digit normalization settings, required address fields, and a geography catalog.

The phone modes are intentionally constrained data values, not executable regexes or scripts:

- `E164`: accepts international E.164 numbers only.
- `IR_MOBILE_OR_E164`: normalizes an Iranian national mobile number to the configured calling code, or accepts E.164.

Geography entries have stable IDs, localized names, and nested cities. Set `geography.enforceCatalog=true` only when the file contains the complete approved geography catalog for that country; otherwise the catalog can be used as reference data without rejecting valid cities omitted from an incomplete list.

The bundled Iran file includes all 31 province entries and their provincial capitals as initial city entries. It is **not** represented as an exhaustive list of every Iranian city. The catalog is deliberately non-enforcing until a complete, license-reviewed municipal dataset is supplied.

## Observability and future PCC boundary

Startup logs contain country code, policy version, SHA-256 of the policy file, filename, active default, and enabled country codes. They never contain address, recipient, buyer, or phone values.

The in-memory registry exposes metadata-only lifecycle events for policy registration, default-country changes, and disabling a policy. Runtime file changes are not watched: deployments activate a new version by restarting the process. A future PCC integration can replace the file loader with a durable policy source and owner authorization/approval/audit adapter while continuing to provide the same registry contract. The Address domain does not implement its own settings UI, owner management, approval workflow, or policy database.
