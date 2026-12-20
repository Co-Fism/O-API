import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { StructuredLogService } from '../src/Shared/Monitoring/StructuredLog.service.ts';

function createService() {
    const emitted = [];
    const persisted = [];
    const logger = {
        log: (record, message) => emitted.push({ record, message }),
        warn: (record, message) => emitted.push({ record, message }),
        error: (record, message) => emitted.push({ record, message }),
        debug: (record, message) => emitted.push({ record, message }),
    };
    const config = { get: () => undefined };
    const requestContext = { get: () => ({ requestId: 'req-safe', traceId: 'trace-safe' }) };
    const service = new StructuredLogService(logger, requestContext, config, {});
    service.initialize = async () => {};
    service.appendRotating = async (_fileName, line) => persisted.push(JSON.parse(line));
    return { service, emitted, persisted };
}

test('redacts normalized credential and personal-data key variants recursively', () => {
    const { service } = createService();
    const sanitized = service.sanitize({
        access_token: 'a',
        refreshToken: 'b',
        apiKey: 'c',
        api_key: 'd',
        clientSecret: 'e',
        secretAccessKey: 'f',
        session_token: 'g',
        authorization: 'Bearer secret',
        nested: [{ private_key: 'f', storageKey: 'g', safeField: 'visible' }],
    });

    for (const key of ['access_token', 'refreshToken', 'apiKey', 'api_key', 'clientSecret', 'secretAccessKey', 'session_token', 'authorization']) {
        assert.equal(sanitized[key], '[REDACTED]', key);
    }
    assert.equal(sanitized.nested[0].private_key, '[REDACTED]');
    assert.equal(sanitized.nested[0].storageKey, '[REDACTED]');
    assert.equal(sanitized.nested[0].safeField, 'visible');
});

test('record metadata cannot be overwritten by caller data and both sinks receive redacted records', async () => {
    const { service, emitted, persisted } = createService();
    await service.record('security', 'warn', 'security.test_event', {
        category: 'FORGED',
        event: 'forged.event',
        time: 'not-a-time',
        requestId: 'forged-request',
        access_token: 'must-not-leak',
        nested: { api_key: 'must-not-leak-either' },
    });

    assert.equal(emitted.length, 1);
    assert.equal(persisted.length, 1);
    for (const record of [emitted[0].record, persisted[0]]) {
        assert.equal(record.category, 'SECURITY');
        assert.equal(record.event, 'security.test_event');
        assert.notEqual(record.time, 'not-a-time');
        assert.equal(record.requestId, 'req-safe');
        assert.equal(record.access_token, '[REDACTED]');
        assert.equal(record.nested.api_key, '[REDACTED]');
    }
    assert.equal(emitted[0].record.traceId, 'trace-safe');
});

test('Address and User identity canaries are redacted from console and persisted logs', async () => {
    const { service, emitted, persisted } = createService();
    const canaries = [
        'CANARY_FULL_NAME_7f1',
        'CANARY_SENDER_NAME_7f2',
        'CANARY_RECIPIENT_NAME_7f3',
        'CANARY_ADDRESS_LINE_7f4',
        'CANARY_STREET_7f5',
        'CANARY_POSTAL_CODE_7f6',
        'CANARY_PHONE_NUMBER_7f7',
        'CANARY_EMAIL_ADDRESS_7f8',
        'CANARY_ACCESS_TOKEN_7f9',
        'CANARY_OTP_CODE_7fa',
    ];
    await service.record('security', 'warn', 'address.profile.failure', {
        fullName: canaries[0],
        senderFullName: canaries[1],
        recipient: { fullName: canaries[2], phone: canaries[6] },
        address: { addressLine: canaries[3], street: canaries[4], postalCode: canaries[5] },
        phoneNumber: canaries[6],
        emailAddress: canaries[7],
        accessToken: canaries[8],
        otp: canaries[9],
    });

    assert.equal(emitted.length, 1);
    assert.equal(persisted.length, 1);
    const serialized = JSON.stringify({ console: emitted[0], persisted: persisted[0] });
    for (const canary of canaries) {
        assert.equal(serialized.includes(canary), false, `sensitive canary leaked: ${canary}`);
    }
    assert.equal(emitted[0].record.fullName, '[REDACTED]');
    assert.equal(emitted[0].record.senderFullName, '[REDACTED]');
    assert.equal(emitted[0].record.recipient, '[REDACTED]');
    assert.equal(emitted[0].record.address, '[REDACTED]');
});


test('throttle events aggregate without per-request console or file writes', async () => {
    const { service, emitted, persisted } = createService();
    await Promise.all(Array.from({ length: 2500 }, () =>
        service.record('throttle', 'warn', 'http.throttled', {
            requestId: 'must-not-be-persisted',
            route: '/attacker-controlled-path',
            ip: '192.0.2.99',
        }, 'Request rate limit exceeded'),
    ));
    assert.equal(emitted.length, 0);
    assert.equal(persisted.length, 0);
    await service.flushThrottleAggregate();
    assert.equal(emitted.length, 1);
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].event, 'http.throttle_aggregate');
    assert.equal(persisted[0].count, 2500);
    assert.equal(persisted[0].category, 'THROTTLE');
    assert.equal(Object.hasOwn(persisted[0], 'requestId'), false);
    assert.equal(Object.hasOwn(persisted[0], 'route'), false);
    assert.equal(Object.hasOwn(persisted[0], 'ip'), false);
});


test('Pino HTTP auto-logging excludes 429 because rate-limit events use bounded aggregation', () => {
    const source = readFileSync(new URL('../src/app.module.ts', import.meta.url), 'utf8');
    assert.match(source, /customLogLevel:\s*\(_req,\s*res,\s*err\)\s*=>\s*\{[\s\S]*?if\s*\(res\.statusCode\s*===\s*429\)\s*return\s*'silent'/);
});
