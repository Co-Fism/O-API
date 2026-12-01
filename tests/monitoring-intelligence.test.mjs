import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitoringIntelligenceService } from '../src/Modules/Bots/MI/Application/Services/MonitoringIntelligence.service.ts';

const fixtures = [
    { time: new Date().toISOString(), category: 'slow', event: 'mongodb.slow_operation', command: 'find', database: 'shop', durationMs: 10, route: '/products' },
    { time: new Date().toISOString(), category: 'slow', event: 'mongodb.slow_operation', command: 'find', database: 'shop', durationMs: 30, route: '/products' },
    { time: new Date().toISOString(), category: 'serverError', event: 'http.exception', message: 'Internal error' },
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
    assert.equal(result.recordsAnalyzed, 4);
    assert.equal(result.categories.slow, 2);
    assert.equal(result.categories.serverError, 1);
    assert.equal(result.endpoints[0].key, '/products');
    assert.equal(result.slowOperations.latency.averageMs, 20);
    assert.equal(result.slowOperations.latency.p50Ms, 10);
    assert.equal(result.slowOperations.latency.p95Ms, 30);
    assert.equal(result.slowOperations.top[0].averageDurationMs, 20);
});

test('error analysis separates error categories and groups recurring events', async () => {
    const result = await createService().errors('24h');
    assert.equal(result.count, 2);
    assert.equal(result.byEvent.length, 2);
});

test('rejects unsupported time ranges', async () => {
    await assert.rejects(() => createService().overview('2y'), /range must be one of/);
});
