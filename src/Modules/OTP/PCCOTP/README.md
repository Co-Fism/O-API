# PCCOTP — OTP Policy and Control Center

PCCOTP is the specialized policy authority owned by the OTP module. It governs
only capabilities that the OTP Engine can actually execute.

Planned policy surface:

- registered module/service consumers and their lifecycle state;
- allowed OTP purposes per consumer;
- allowed assertion kinds and maximum assurance levels;
- permitted delivery channels and provider routing policy;
- TTL, attempt, cooldown, resend and rate-limit ceilings;
- receipt lifetime, binding requirements and replay controls;
- operational modes, provider health policy and emergency disable controls;
- policy versioning, change authorization and audit.

A consumer may request an assurance level or temporary assertion, but cannot
create, broaden or approve that policy itself. PCCOTP evaluates the request and
returns an effective policy decision to the OTP application layer.

PCCOTP does not own consumer identity, login challenges, sessions, JWTs or
business workflow state. No PCCOTP runtime or persistence is active yet.
