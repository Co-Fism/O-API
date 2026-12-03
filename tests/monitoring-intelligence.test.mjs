import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitoringIntelligenceService } from '../src/Modules/Bots/MI/Application/Services/MonitoringIntelligence.service.ts';

const fixtures = [
    { time: new Date().toISOString(), category: 'slow', event: 'mongodb.slow_operation', command: 'find', database: 'shop', durationMs: 10, route: '/products' },
    { time: new Date().toISOString(), category: 'slow', event: 'mongodb.slow_operation', command: 'find', database: 'shop', durationMs: 30, route: '/products' },
    { time: new Date().toISOString(), category: 'business', event: 'http.request', command: 'GET', durationMs: 5, route: '/users/123456' },
    { time: new Date().toISOString(), category: 'serverError', event: 'http.exception', message: 'secret user@example.com token abc123' },
    { time: new Date().toISOString(), category: 'clientError', event: 'http.validation', message: 'Invalid input' },
];

function createService() {
    return new MonitoringIntelligenceService({
        find: async ({ categories, from, to, limit }) => fixtures.filter((item) =>
            categories.some((category) => category.toLowerCase() === String(item.category).toLowerCase())
            && Date.parse(item.time) >= from.getTime() && Date.parse(item.time) <= to.getTime(),
        ).slice(-limit),
    });
}

test('overview aggregates categories, endpoint groups and slow latency percentiles', async () => {
    const result = await createService().overview('24h');
    assert.equal(result.recordsAnalyzed, 5);
    assert.equal(result.categories.slow, 2);
    assert.equal(result.categories.serverError, 1);
    assert.equal(result.endpoints.some((item) => item.key === '/users/:id'), true);
    assert.equal(result.slowOperations.latency.averageMs, 20);
    assert.equal(result.slowOperations.latency.p50Ms, 10);
    assert.equal(result.slowOperations.latency.p95Ms, 30);
    assert.equal(result.slowOperations.top[0].averageDurationMs, 20);
});

test('error analysis separates error categories and groups recurring events', async () => {
    const result = await createService().errors('24h');
    assert.equal(result.count, 2);
    assert.equal(result.byEvent.length, 2);
    assert.equal(result.byEvent.some((item) => item.key.includes('secret') || item.key.includes('user@example.com')), false);
    assert.equal(result.byEvent.some((item) => item.key === 'http.exception'), true);
});

test('rejects unsupported time ranges', async () => {
    await assert.rejects(() => createService().overview('2y'), /range must be one of/);
});


import { MonitoringAIService } from '../src/Modules/Bots/MI/Application/Services/MonitoringAI.service.ts';

test('AI provider failure preserves local intelligence response', async () => {
    const local = {
        overview: async () => ({ recordsAnalyzed: 4, categories: { slow: 2 }, endpoints: [], errors: { count: 1 }, slowOperations: { count: 2 } }),
        errors: async () => { throw new Error('AI analysis must reuse the overview snapshot'); },
        slowOperations: async () => { throw new Error('AI analysis must reuse the overview snapshot'); },
    };
    const provider = {
        isAvailable: () => true,
        analyze: async () => { throw new Error('provider unavailable'); },
    };
    const result = await new MonitoringAIService(local, provider).analyze('24h');
    assert.equal(result.mode, 'local');
    assert.equal(result.externalAI.status, 'failed_using_local_analysis');
    assert.equal(result.overview.recordsAnalyzed, 4);
    assert.equal(result.aiAnalysis, null);
});

test('AI disabled or unconfigured returns local analysis without a network call', async () => {
    let calls = 0;
    const local = {
        overview: async () => ({ recordsAnalyzed: 1, categories: {}, endpoints: [], errors: {}, slowOperations: {} }),
        errors: async () => { throw new Error('AI analysis must reuse the overview snapshot'); },
        slowOperations: async () => { throw new Error('AI analysis must reuse the overview snapshot'); },
    };
    const provider = { isAvailable: () => false, analyze: async () => { calls++; throw new Error('must not run'); } };
    const result = await new MonitoringAIService(local, provider).analyze('1h');
    assert.equal(result.externalAI.status, 'unavailable_using_local_analysis');
    assert.equal(calls, 0);
});


test('external AI receives redacted aggregate keys rather than identifiers', async () => {
    let captured;
    const local = {
        overview: async () => ({ recordsAnalyzed: 1, categories: {}, endpoints: [{ key: '/users/123456', count: 1 }], errors: { count: 1, top: [{ key: 'http.exception' }] }, slowOperations: { count: 0, latency: {}, top: [] } }),
        errors: async () => ({ count: 1, byEvent: [{ key: 'user-123456789012345678901234' }], byCategory: [] }),
        slowOperations: async () => ({ count: 0, latency: {}, groups: [] }),
    };
    const provider = { isAvailable: () => true, analyze: async (input) => { captured = input; return { summary: 'ok', findings: [], limitations: [], provider: 'test' }; } };
    await new MonitoringAIService(local, provider).analyze('1h');
    assert.equal(captured.overview.endpoints[0].key, '/users/:id');
    assert.equal(captured.errors.byEvent[0].key.includes('123456'), false);
});
