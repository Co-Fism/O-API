# O-API Backend Standards & Package Composition

> **Status: Future product and architecture direction — documentation only.** This document records the intended standards and package-selection model. It does not claim that a package catalog, entitlement engine, billing integration, feature gates, or all listed standards have been implemented.

## 1. Purpose

O-API is intended to offer backend capabilities through a set of named, independently selectable standards. A customer may combine different maturity/commercial levels across standards to compose a backend package suited to their needs.

The standards are not five independent deployments by definition. They are product and capability boundaries that must be mapped to the actual modular-monolith architecture and its future supported deployment model.

## 2. Standard catalog

| Code | Standard | Availability | Levels |
|---|---|---|---|
| PCC | Platform Control Center | Core standard; minimum baseline applies | N, B, E |
| SA | Seller Apps | Core standard; minimum baseline applies | N, B, E |
| O-AI | Dedicated O-API AI | Optional capability | N, B, E, D |
| O-BOTS | O-API Bots | Core standard; minimum baseline applies | N, B, E |
| MP | Master Product | Core standard; minimum baseline applies | N, B, E |

Every standard except O-AI has a required baseline in the intended product composition. O-AI is optional: a customer may select a supported AI level or explicitly select D (disabled / no AI).

## 3. Level and code convention

For PCC, SA, O-BOTS, and MP:

- **N — Normal:** the standard's defined baseline capability set.
- **B — Better:** an expanded capability set with additional controls, flexibility, or operational capabilities.
- **E — Enterprise:** advanced organizational, governance, assurance, and commercial capabilities.

For O-AI:

- **NO-AI — Normal O-AI:** O-AI enabled at Normal level.
- **BO-AI — Better O-AI:** O-AI enabled at Better level.
- **EO-AI — Enterprise O-AI:** O-AI enabled at Enterprise level.
- **DO-AI — Disabled O-AI:** no O-AI capability is enabled for the package.

The leading letter is the selected level/status, not a security rating that guarantees immunity, certification, or a particular compliance outcome. Exact feature entitlements and acceptance criteria must be documented for each standard and level before commercial launch.

## 4. Independent package composition

Customers may select a level independently for each standard, subject to compatibility and dependency validation. A package is therefore a composition, not one global N/B/E plan.

Example:

| Selected code | Meaning |
|---|---|
| BPCC | Platform Control Center — Better |
| ESA | Seller Apps — Enterprise |
| DO-AI | O-AI — Disabled |
| BO-BOTS | O-BOTS — Better |
| NMP | Master Product — Normal |

This example illustrates the intended selection model; it is not a currently purchasable or implemented plan.

The package model should support:

- Independent selection and future upgrade/downgrade of each standard.
- A versioned package manifest containing the selected standard, level/status, and applicable standard version.
- Compatibility and dependency validation before activation.
- A clear list of included features and entitlements for each selected level.
- Safe transitions that do not silently delete customer data or weaken mandatory security controls.
- Effective-date, subscription/contract state, and change-history records.
- Explicit handling of unsupported combinations and migration requirements.

## 5. Separate standard level, entitlement, and runtime configuration

These are three different concepts and must not be collapsed into one flag:

1. **Standard Level:** which level of a standard is included in the customer's package.
2. **Feature Entitlement:** which registered capabilities the package permits the customer to use.
3. **Runtime Configuration:** how an entitled capability is configured and behaves within its allowed bounds.

A UI visibility check is not an entitlement enforcement mechanism. Server-side execution paths must validate the effective entitlement. An unpurchased or disabled capability must not be activated through a direct API call, internal event, background worker, or alternate route.

EPCC/PCC configuration may configure an entitled capability, but must not grant an entitlement that the package does not include. Conversely, package entitlement does not automatically grant a user permission to perform an operation; authorization remains a separate decision.

## 6. Universal security baseline

Security is a platform-wide requirement, not an optional paid add-on. Every package and every standard must comply with mandatory O-API security controls regardless of N, B, E, or DO-AI selection.

The baseline must include, as applicable:

- Tenant isolation and server-side tenant/resource ownership enforcement.
- Authentication and authorization with default-deny behavior for protected operations.
- Protection against privilege escalation and unauthorized cross-tenant access.
- Secure handling of credentials, secrets, and sensitive data.
- Input validation, bounded resource consumption, and abuse protection.
- Security-relevant audit evidence and safe logging.
- Secure service-to-service and event boundaries.
- Dependency, build, and release hygiene appropriate to the deployment.
- Recovery and incident-handling requirements appropriate to the data and service.

Higher levels may add configurable controls, stronger assurance, advanced identity/device governance, richer audit and reporting, organization-wide policies, and additional operational capabilities. They must not be the only levels that receive essential protections. No package level or tenant setting may disable the platform's mandatory security guardrails.

O-AI being disabled through DO-AI does not disable the universal security baseline or the security requirements of PCC, SA, O-BOTS, or MP.

## 7. Standard-specific responsibility

Each standard owns its domain-specific feature set and acceptance criteria while inheriting the universal platform baseline.

| Standard | Domain-specific responsibility examples |
|---|---|
| PCC | Tenant platform configuration, policy governance, approved operational settings, configuration lifecycle, and control-plane workflows |
| SA | Seller onboarding/application workflows, verification, seller documents, review lifecycle, and seller governance integration |
| O-AI | Approved AI providers/models, model and tool access, quotas, budgets, prompt/input boundaries, and AI-agent governance |
| O-BOTS | Bot identity, permitted actions, execution limits, event/webhook handling, and bot lifecycle |
| MP | Canonical product identity, catalog integrity, identifiers, product status, and product data governance |

The table defines intended product boundaries, not a claim that every example is implemented today. Existing repository implementation and maturity must be assessed separately.

## 8. Future Package & Entitlement Management

A future package/entitlement capability (working name: **O-PEM — O-API Package & Entitlement Management**) should own:

- Package composition and versioned manifests.
- Standard-level selection and entitlement calculation.
- Compatibility/dependency rules.
- Subscription/contract entitlement state and effective dates.
- Server-side entitlement evaluation and cache/version invalidation.
- Upgrade, downgrade, suspension, expiry, and reactivation transitions.
- Audit history and explainable entitlement decisions.
- Safe integration with billing/contract systems without coupling domain modules directly to a payment provider.

This is a proposed architectural responsibility, not an existing implemented module. The final name and module boundary remain subject to repository/domain audit.

## 9. Acceptance principles before commercial availability

Before any standard level is sold or represented as available:

- Its feature set and exclusions are explicitly documented.
- Its version and compatibility contract are defined.
- Its server-side entitlement enforcement is tested, including direct API and background execution paths.
- Cross-tenant access and privilege-escalation tests pass.
- Upgrade/downgrade and partial-failure behavior are tested.
- Mandatory security controls remain enabled at every level.
- Operational requirements, limits, support boundaries, and recovery expectations are documented.
- Marketing claims do not imply certifications or guarantees that have not been independently assessed.

## 10. Current implementation status

The standard catalog, N/B/E levels, O-AI optionality, code convention, hybrid package composition, and O-PEM are **future product/architecture direction only**. This document does not assert that the standards are all implemented, that these codes are available for purchase, or that subscription billing and entitlement enforcement exist.

Current code maturity must continue to be described by the actual modules, tests, integrations, and operational acceptance in the repository. Documentation of a future standard is not implementation evidence.
