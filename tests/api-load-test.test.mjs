import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePaths, percentile, summarizeStage } from '../scripts/api-load-test.mjs';

test('accepts only explicit relative GET paths', () => {
    assert.deepEqual(parsePaths('/api-json,/products'), ['/api-json', '/products']);
    assert.throws(() => parsePaths('https://example.com/'), /must start with one slash/);
    assert.throws(() => parsePaths('//example.com/path'), /must start with one slash/);
    assert.throws(() => parsePaths(''), /at least one explicitly approved GET path/);
});

test('calculates nearest-rank percentiles and stage aggregates', () => {
    assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
    assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
    const result = summarizeStage([
        { status: 200, durationMs: 10 },
        { status: 503, durationMs: 20 },
        { status: null, durationMs: 30, error: 'TimeoutError' },
    ], 1000, 3);
    assert.equal(result.requests, 3);
    assert.equal(result.errorRate, 0.6667);
    assert.equal(result.statusCounts['200'], 1);
    assert.equal(result.statusCounts['503'], 1);
    assert.equal(result.statusCounts.network_error, 1);
    assert.equal(result.latencyMs.p50, 20);
});
