import * as Sentry from '@sentry/nestjs';

function redactSensitiveData(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => redactSensitiveData(item));
    }

    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(([key, item]) => [
                key,
                /password|passwd|token|secret|authorization|cookie|otp|verification.?code|email/i.test(key)
                    ? '[REDACTED]'
                    : redactSensitiveData(item),
            ]),
        );
    }

    return value;
}

// Initialize before importing the NestJS application.
// Development captures all transactions; production defaults to 10% to control volume.
const configuredTraceRate = Number(process.env.SENTRY_TRACES_SAMPLE_RATE);
const defaultTraceRate = process.env.NODE_ENV === 'production'
    ? 0.1
    : process.env.NODE_ENV === 'test' ? 0 : 1;
const tracesSampleRate = process.env.SENTRY_TRACES_SAMPLE_RATE?.trim()
    ? Number.isFinite(configuredTraceRate) && configuredTraceRate >= 0 && configuredTraceRate <= 1
        ? configuredTraceRate
        : defaultTraceRate
    : defaultTraceRate;

Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    // Capture HTTP transactions and NestJS lifecycle spans according to the configured sample rate.
    tracesSampleRate,
    beforeSend(event) {
        if (event.request) {
            if (event.request.headers) {
                event.request.headers = redactSensitiveData(event.request.headers) as typeof event.request.headers;
            }
            if (event.request.data !== undefined) {
                event.request.data = redactSensitiveData(event.request.data) as typeof event.request.data;
            }
            delete event.request.cookies;
            delete event.request.query_string;
            const requestUrl = event.request.url;
            if (requestUrl) {
                event.request.url = requestUrl.split('?')[0] ?? requestUrl;
            }
        }

        if (event.user) {
            delete event.user.email;
            delete event.user.username;
            delete event.user.ip_address;
        }

        if (event.extra) {
            event.extra = redactSensitiveData(event.extra) as typeof event.extra;
        }

        if (event.contexts) {
            event.contexts = redactSensitiveData(event.contexts) as typeof event.contexts;
        }

        return event;
    },
    beforeBreadcrumb(breadcrumb) {
        if (breadcrumb.data) {
            breadcrumb.data = redactSensitiveData(breadcrumb.data) as typeof breadcrumb.data;
        }
        return breadcrumb;
    },
});
