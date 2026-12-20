import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySmtpProbeFailure, InfrastructureStatusService } from '../src/Shared/Monitoring/InfrastructureStatus.service.ts';

test('a single SMTP timeout is degraded, not a major outage', () => {
    const failure = classifySmtpProbeFailure({
        code: 'ETIMEDOUT',
        command: 'CONN',
        message: 'connection timed out; password=do-not-log',
    }, 1);

    assert.equal(failure.status, 'degraded_performance');
    assert.equal(failure.message, 'SMTP health check could not complete because of a network or timeout failure');
    assert.deepEqual(failure.diagnostics, {
        category: 'timeout_or_network',
        consecutiveFailures: 1,
        smtpErrorCode: 'ETIMEDOUT',
        command: 'CONN',
    });
    assert.equal(JSON.stringify(failure).includes('do-not-log'), false);
});

test('a repeated transient SMTP failure escalates after the second consecutive probe', () => {
    const first = classifySmtpProbeFailure({ code: 'ECONNRESET' }, 1);
    const second = classifySmtpProbeFailure({ code: 'ECONNRESET' }, 2);

    assert.equal(first.status, 'degraded_performance');
    assert.equal(second.status, 'major_outage');
    assert.equal(second.diagnostics.consecutiveFailures, 2);
});

test('SMTP authentication failures are immediately classified as major outages', () => {
    const failure = classifySmtpProbeFailure({
        code: 'EAUTH',
        responseCode: 535,
        command: 'AUTH PLAIN',
        message: '535 authentication failed for user@example.invalid secret-value',
    }, 1);

    assert.equal(failure.status, 'major_outage');
    assert.equal(failure.diagnostics.category, 'authentication');
    assert.equal(failure.diagnostics.responseCode, 535);
    assert.equal(failure.diagnostics.command, 'AUTH PLAIN');
    assert.equal(JSON.stringify(failure).includes('user@example.invalid'), false);
    assert.equal(JSON.stringify(failure).includes('secret-value'), false);
});

test('permanent SMTP rejection is major while temporary 4xx rejection uses consecutive-failure policy', () => {
    const permanent = classifySmtpProbeFailure({ responseCode: 550 }, 1);
    const temporaryFirst = classifySmtpProbeFailure({ responseCode: 421 }, 1);
    const temporarySecond = classifySmtpProbeFailure({ responseCode: 421 }, 2);

    assert.equal(permanent.status, 'major_outage');
    assert.equal(permanent.diagnostics.category, 'smtp_rejection');
    assert.equal(temporaryFirst.status, 'degraded_performance');
    assert.equal(temporarySecond.status, 'major_outage');
});

test('unknown failures retain only bounded metadata and never expose provider error text', () => {
    const failure = classifySmtpProbeFailure({
        code: 'UNSAFE CODE WITH DATA',
        command: 'AUTH user@example.invalid',
        responseCode: 0,
        message: 'private SMTP response with password',
    }, 1);

    assert.equal(failure.status, 'degraded_performance');
    assert.equal(failure.diagnostics.category, 'unknown');
    assert.equal(failure.diagnostics.smtpErrorCode, undefined);
    assert.equal(failure.diagnostics.command, undefined);
    assert.equal(failure.diagnostics.responseCode, undefined);
    assert.equal(JSON.stringify(failure).includes('private SMTP response'), false);
    assert.equal(JSON.stringify(failure).includes('user@example.invalid'), false);
});

test('public status hides SMTP diagnostic details while retaining a generic health state', () => {
    const service = Object.create(InfrastructureStatusService.prototype);
    service.services = new Map([['smtp', {
        name: 'smtp',
        status: 'degraded_performance',
        checkedAt: new Date().toISOString(),
        latencyMs: 10003,
        message: 'SMTP authentication failed; verify provider credentials and account access',
        smtpDiagnostics: {
            category: 'authentication',
            consecutiveFailures: 1,
            smtpErrorCode: 'EAUTH',
            command: 'AUTH PLAIN',
            responseCode: 535,
        },
    }]]);
    service.updatedAt = new Date().toISOString();

    const result = service.getStatus();
    assert.equal(result.status, 'degraded_performance');
    assert.equal(result.services[0].message, 'SMTP health check failed');
    assert.equal('smtpDiagnostics' in result.services[0], false);
    assert.equal(JSON.stringify(result).includes('EAUTH'), false);
    assert.equal(JSON.stringify(result).includes('AUTH PLAIN'), false);
});
