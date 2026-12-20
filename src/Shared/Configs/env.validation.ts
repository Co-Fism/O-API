import { isAbsolute } from 'node:path';
import { z } from 'zod';

const booleanFromEnv = z.preprocess(
    (value) => typeof value === 'string' ? value.toLowerCase() === 'true' : value,
    z.boolean(),
);

const envSchema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().default(3000),
    MONGO_URI: z.string().startsWith('mongodb', {
        message: 'MONGO_URI must be a valid MongoDB connection string',
    }),
    JWT_SECRET: z.string().min(32, {
        message: 'JWT_SECRET must be at least 32 characters long for security',
    }),
    JWT_EXPIRES_IN: z.string().default('1d'),
    ADDRESS_DEFAULT_COUNTRY_CODE: z.string().regex(/^[A-Za-z]{2}$/).default('IR'),
    ADDRESS_COUNTRY_POLICY_DIR: z.string().min(1).optional(),
    ADDRESS_COUNTRY_GEOGRAPHY_DIR: z.string().min(1).optional(),
    AUDIT_AWS_ENABLED: booleanFromEnv.default(false),
    SHARED_AUDIT_HMAC_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
    AUDIT_AWS_MODE: z.enum(['aws', 'localstack']).default('localstack'),
    AWS_REGION: z.string().regex(/^[a-z]{2}(?:-[a-z0-9]+)+-[0-9]$/).optional(),
    AWS_ENDPOINT: z.string().url().optional(),
    AUDIT_AWS_KMS_ACTIVE_KEY_ARN: z.string().regex(/^arn:[a-z0-9-]+:kms:[a-z0-9-]+:\d{12}:key\/[A-Za-z0-9-]+$/).optional(),
    AUDIT_AWS_KMS_VERIFICATION_KEY_ARNS: z.string().min(1).optional(),
    AUDIT_AWS_S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/).optional(),
    AUDIT_AWS_S3_RETENTION_DAYS: z.coerce.number().int().min(1).max(36500).default(3650),
    AUDIT_AWS_S3_PREFIX: z.string().min(1).max(151).default('audit-checkpoints/v1'),
    AUDIT_CHECKPOINT_WORKER_ID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/).optional(),
    TRAFFIC_CONTROL_SERVER_ID: z.string().min(1).max(128).optional(),
    TRUST_PROXY: z.string().min(1).optional(),
    SENTRY_DSN: z.string().optional(),
    SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).optional(),
    MONGODB_SLOW_QUERY_THRESHOLD_MS: z.coerce.number().int().positive().default(100),
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(5000),
    INFRA_MONITOR_INTERVAL_MS: z.coerce.number().int().min(5000).default(30000),
    INFRA_DISK_DEGRADED_PERCENT: z.coerce.number().min(1).max(99).default(85),
    INFRA_DISK_OUTAGE_PERCENT: z.coerce.number().min(2).max(100).default(95),
    INFRA_MEMORY_DEGRADED_PERCENT: z.coerce.number().min(1).max(99).default(85),
    INFRA_MEMORY_OUTAGE_PERCENT: z.coerce.number().min(2).max(100).default(95),
    INFRA_CPU_DEGRADED_PERCENT: z.coerce.number().min(1).max(99).default(85),
    INFRA_CPU_OUTAGE_PERCENT: z.coerce.number().min(2).max(100).default(95),
    INFRA_EXTERNAL_CHECK_INTERVAL_MS: z.coerce.number().int().min(15000).default(60000),
    INFRA_METRICS_TO_SENTRY: booleanFromEnv.default(true),
    INFRA_STATUS_API_KEY: z.string().min(32).optional(),
    INFRA_EVIDENCE_HMAC_SECRET: z.string().min(32).optional(),
    REDIS_URL: z.preprocess(value => value === '' ? undefined : value, z.string().url().optional()),
    REDIS_TLS_CA_FILE: z.string().min(1).optional(),
    REDIS_HOST: z.string().default('localhost'),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
    MI_AI_ENABLED: booleanFromEnv.default(false),
    MI_AI_BASE_URL: z.string().url().optional(),
    MI_AI_API_KEY: z.string().min(1).optional(),
    MI_AI_MODEL: z.string().min(1).optional(),
    MI_AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(8000),
    MI_AI_CIRCUIT_COOLDOWN_MS: z.coerce.number().int().min(10000).max(600000).default(60000),
    PRIVATE_SELLER_DOCUMENT_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/, 'PRIVATE_SELLER_DOCUMENT_KEY must be 64 hexadecimal characters'),
    SELLER_APPLICATION_AUDIT_HMAC_KEY: z.string().min(32).optional(),
    PRIVATE_SELLER_DOCUMENT_DIR: z.string().min(1).optional(),
    CLAMAV_HOST: z.string().min(1),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    // Global Redis-backed limits are shared by every API replica.
    HTTP_UPLOAD_MAX_CONCURRENT: z.coerce.number().int().min(1).max(64).default(4),
    HTTP_UPLOAD_MAX_DURATION_MS: z.coerce.number().int().min(10000).max(300000).default(120000),
    SELLER_IMAGE_MAX_CONCURRENT: z.coerce.number().int().min(1).max(32).default(2),
    CLAMAV_MAX_CONCURRENT_SCANS: z.coerce.number().int().min(1).max(64).default(2),
    CLAMAV_SCAN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(12000),

    NOTIFICATION_PROVIDER: z.enum(['mock', 'smtp', 'brevo-smtp']).default('mock'),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: booleanFromEnv.default(false),
    SMTP_REQUIRE_TLS: booleanFromEnv.default(true),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    SMTP_FROM_EMAIL: z.string().email().optional(),
    SMTP_FROM_NAME: z.string().default('O-API'),
    SMTP_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    SMTP_GREETING_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    SMTP_SOCKET_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
}).superRefine((config, ctx) => {
    if (config.REDIS_URL) {
        let redisUrl: URL | undefined;
        try { redisUrl = new URL(config.REDIS_URL); } catch { /* URL schema reports invalid values. */ }
        if (redisUrl && !['redis:', 'rediss:'].includes(redisUrl.protocol)) {
            ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'REDIS_URL must use redis:// or rediss://.' });
        }
        if (config.NODE_ENV === 'production' && redisUrl?.protocol !== 'rediss:') {
            ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'Production Redis connections must use rediss:// TLS.' });
        }
        if (config.NODE_ENV === 'production' && !redisUrl?.password) {
            ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'Production REDIS_URL must include Redis authentication credentials.' });
        }
    } else if (config.NODE_ENV === 'production') {
        ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'Production requires REDIS_URL with rediss:// TLS and authentication.' });
    }
    if (config.REDIS_TLS_CA_FILE && (!config.REDIS_URL || !config.REDIS_URL.toLowerCase().startsWith('rediss://'))) {
        ctx.addIssue({ code: 'custom', path: ['REDIS_TLS_CA_FILE'], message: 'REDIS_TLS_CA_FILE requires a rediss:// REDIS_URL.' });
    }
    if (config.REDIS_TLS_CA_FILE && !isAbsolute(config.REDIS_TLS_CA_FILE)) {
        ctx.addIssue({ code: 'custom', path: ['REDIS_TLS_CA_FILE'], message: 'REDIS_TLS_CA_FILE must be an absolute path.' });
    }

    if (config.NODE_ENV === 'production' && config.SHARED_AUDIT_HMAC_KEY) {
        ctx.addIssue({
            code: 'custom',
            path: ['SHARED_AUDIT_HMAC_KEY'],
            message: 'Production must use the AWS/KMS Shared EventAudit composition, not a local HMAC key.',
        });
    }

    if (config.AUDIT_AWS_ENABLED) {
        for (const key of ['AWS_REGION', 'AUDIT_AWS_KMS_ACTIVE_KEY_ARN', 'AUDIT_AWS_KMS_VERIFICATION_KEY_ARNS', 'AUDIT_AWS_S3_BUCKET'] as const) {
            if (!config[key]) ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required when AUDIT_AWS_ENABLED=true.` });
        }
        const verificationKeys = (config.AUDIT_AWS_KMS_VERIFICATION_KEY_ARNS ?? '').split(',').map(value => value.trim()).filter(Boolean);
        if (config.AUDIT_AWS_KMS_ACTIVE_KEY_ARN && !verificationKeys.includes(config.AUDIT_AWS_KMS_ACTIVE_KEY_ARN)) {
            ctx.addIssue({ code: 'custom', path: ['AUDIT_AWS_KMS_VERIFICATION_KEY_ARNS'], message: 'The active KMS key must be included in the verification key list.' });
        }
        if (config.AUDIT_AWS_MODE === 'localstack' && !config.AWS_ENDPOINT) {
            ctx.addIssue({ code: 'custom', path: ['AWS_ENDPOINT'], message: 'AWS_ENDPOINT is required for explicit LocalStack mode.' });
        }
        if (config.AUDIT_AWS_MODE === 'aws' && config.AWS_ENDPOINT) {
            ctx.addIssue({ code: 'custom', path: ['AWS_ENDPOINT'], message: 'AWS_ENDPOINT is forbidden in real AWS mode.' });
        }
        if (config.NODE_ENV === 'production' && config.AUDIT_AWS_MODE !== 'aws') {
            ctx.addIssue({ code: 'custom', path: ['AUDIT_AWS_MODE'], message: 'Production audit storage must use real AWS; LocalStack is forbidden.' });
        }
    }

    if (config.MI_AI_ENABLED && (!config.MI_AI_BASE_URL || !config.MI_AI_API_KEY || !config.MI_AI_MODEL)) {
        ctx.addIssue({ code: 'custom', path: ['MI_AI_ENABLED'], message: 'MI_AI_BASE_URL, MI_AI_API_KEY and MI_AI_MODEL are required when MI_AI_ENABLED=true.' });
    }
    if (config.MI_AI_ENABLED && config.NODE_ENV === 'production' && config.MI_AI_BASE_URL) {
        let aiUrl: URL | undefined;
        try { aiUrl = new URL(config.MI_AI_BASE_URL); } catch { /* URL schema reports invalid values. */ }
        if (aiUrl && aiUrl.protocol !== 'https:') {
            ctx.addIssue({ code: 'custom', path: ['MI_AI_BASE_URL'], message: 'MI_AI_BASE_URL must use HTTPS in production.' });
        }
    }

    for (const [degradedKey, outageKey] of [
        ['INFRA_DISK_DEGRADED_PERCENT', 'INFRA_DISK_OUTAGE_PERCENT'],
        ['INFRA_MEMORY_DEGRADED_PERCENT', 'INFRA_MEMORY_OUTAGE_PERCENT'],
        ['INFRA_CPU_DEGRADED_PERCENT', 'INFRA_CPU_OUTAGE_PERCENT'],
    ] as const) {
        if (config[outageKey] <= config[degradedKey]) {
            ctx.addIssue({
                code: 'custom',
                path: [outageKey],
                message: `${outageKey} must be greater than ${degradedKey}.`,
            });
        }
    }

    if (config.NODE_ENV === 'production' && !config.SELLER_APPLICATION_AUDIT_HMAC_KEY) {
        ctx.addIssue({
            code: 'custom',
            path: ['SELLER_APPLICATION_AUDIT_HMAC_KEY'],
            message: 'Production requires a dedicated Seller Application audit HMAC key of at least 32 characters.',
        });
    }

    if (config.NODE_ENV === 'production' && !['smtp', 'brevo-smtp'].includes(config.NOTIFICATION_PROVIDER)) {
        ctx.addIssue({
            code: 'custom',
            path: ['NOTIFICATION_PROVIDER'],
            message: 'Production requires a real SMTP notification provider; configure smtp.',
        });
    }

    if (config.NOTIFICATION_PROVIDER === 'smtp' || config.NOTIFICATION_PROVIDER === 'brevo-smtp') {
        for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM_EMAIL'] as const) {
            if (!config[key]) {
                ctx.addIssue({
                    code: 'custom',
                    path: [key],
                    message: `${key} is required when NOTIFICATION_PROVIDER=smtp.`,
                });
            }
        }
        if (config.SMTP_SECURE && config.SMTP_PORT !== 465) {
            ctx.addIssue({
                code: 'custom',
                path: ['SMTP_PORT'],
                message: 'Use SMTP port 465 when SMTP_SECURE=true.',
            });
        }
        if (!config.SMTP_SECURE && config.SMTP_PORT === 465) {
            ctx.addIssue({
                code: 'custom',
                path: ['SMTP_SECURE'],
                message: 'SMTP port 465 requires SMTP_SECURE=true.',
            });
        }
    }
});

type EnvConfig = z.infer<typeof envSchema>;

function validateEnv(config: Record<string, unknown>) {
    const parsed = envSchema.safeParse(config);
    if (!parsed.success) {
        console.error('Invalid environment variables:');
        console.error(parsed.error.format());
        throw new Error('Invalid environment variables');
    }
    return parsed.data;
}
export { EnvConfig, type envSchema, validateEnv };
