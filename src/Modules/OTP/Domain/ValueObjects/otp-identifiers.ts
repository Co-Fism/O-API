import { OtpStringValueObject } from './otp-value-object.js';

export class OtpTransactionId extends OtpStringValueObject { public constructor(value: string) { super(value, 'Transaction ID'); } }
export class OtpReceiptId extends OtpStringValueObject { public constructor(value: string) { super(value, 'Receipt ID'); } }
export class OtpConsumerId extends OtpStringValueObject { public constructor(value: string) { super(value, 'Consumer ID'); } }
export class OtpPurpose extends OtpStringValueObject { public constructor(value: string) { super(value, 'Purpose'); } }
export class OtpFlowId extends OtpStringValueObject { public constructor(value: string) { super(value, 'Flow ID'); } }
export class OtpTargetBinding extends OtpStringValueObject { public constructor(value: string) { super(value, 'Target binding'); } }
export class OtpCorrelationId extends OtpStringValueObject { public constructor(value: string) { super(value, 'Correlation ID'); } }
export class OtpIdempotencyKey extends OtpStringValueObject { public constructor(value: string) { super(value, 'Idempotency key'); } }
export class OtpCodeDigest extends OtpStringValueObject { public constructor(value: string) { super(value, 'Code digest'); } }
export class OtpPolicyVersion extends OtpStringValueObject { public constructor(value: string) { super(value, 'Policy version'); } }
