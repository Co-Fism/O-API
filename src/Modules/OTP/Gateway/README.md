# OTP Gateway

The OTP Gateway is the formal inbound boundary for every OTP consumer,
including Auth. Consumers must not import OTP repositories, services,
entities or infrastructure directly.

Planned responsibilities:

- authenticate the calling module/service using service identity, not a
  caller-supplied `consumerId`;
- authorize the consumer-purpose-assertion combination through PCCOTP;
- validate versioned Shared OTP Contracts;
- enforce idempotency, request size, rate limits and timeout budgets;
- preserve server-generated correlation and flow bindings;
- return normalized, non-sensitive errors and opaque verification receipts;
- never perform User lookup, login continuation, JWT/session issuance or
  consumer-domain workflow decisions.

No Gateway controller or route is active in this foundation stage.
