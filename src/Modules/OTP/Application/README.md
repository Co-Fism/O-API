# OTP Application

Owns orchestration use cases for issue, verify, consume, receipt validation,
idempotent retry and recovery.

Application services coordinate domain rules with ports. They do not own
consumer workflows. In particular, they do not decide whether a User needs a
password challenge or issue a User session/JWT.

The application layer is scaffold-only in this stage.
