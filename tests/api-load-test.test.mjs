import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePaths, percentile, summarizeStage, summarizeContainerMetrics } from '../scripts/api-load-test.mjs';

test('accepts only explicit relative GET paths', () => {
    assert.deepEqual(parsePaths('/api-json,/products'), ['/api-json', '/products']);
    assert.throws(() => parsePaths('https://example.com/'), /start with one slash/i);
    assert.throws(() => parsePaths('//example.com/path'), /start with one slash/i);
    assert.throws(() => parsePaths(''), /at least one explicitly approved GET path/);
});

test('calculates nearest-rank percentiles and separates throttling from service errors', () => {
    assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
    assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
    const result = summarizeStage([
        { status: 200, durationMs: 10 },
        { status: 429, durationMs: 12 },
        { status: 503, durationMs: 20 },
        { status: null, durationMs: 30, error: 'TimeoutError' },
    ], 1000, 4);
    assert.equal(result.requests, 4);
    assert.equal(result.successfulRequests, 1);
    assert.equal(result.successRate, 0.25);
    assert.equal(result.successfulRps, 1);
    assert.equal(result.throttledRequests, 1);
    assert.equal(result.throttledRate, 0.25);
    assert.equal(result.serverErrorRequests, 1);
    assert.equal(result.networkErrorRequests, 1);
    assert.equal(result.errorRate, 0.5);
    assert.equal(result.statusCounts['200'], 1);
    assert.equal(result.statusCounts['429'], 1);
    assert.equal(result.statusCounts['503'], 1);
    assert.equal(result.statusCounts.network_error, 1);
    assert.equal(result.latencyMs.p50, 12);
});


test('reports independent throughput and latency metrics for each route', () => {
    const samples = [
        { path: '/categories', status: 200, durationMs: 10 },
        { path: '/categories', status: 200, durationMs: 20 },
        { path: '/products?limit=20', status: 200, durationMs: 80 },
        { path: '/products?limit=20', status: 503, durationMs: 100 },
    ];
    const paths = ['/categories', '/products?limit=20'];
    const elapsedMs = 1000;
    const pathMetrics = paths.map((path) => ({
        path,
        ...summarizeStage(samples.filter((sample) => sample.path === path), elapsedMs, 2),
    }));

    assert.equal(pathMetrics[0].successfulRequests, 2);
    assert.equal(pathMetrics[0].successfulRps, 2);
    assert.equal(pathMetrics[0].latencyMs.p50, 10);
    assert.equal(pathMetrics[1].successfulRequests, 1);
    assert.equal(pathMetrics[1].serverErrorRequests, 1);
    assert.equal(pathMetrics[1].errorRate, 0.5);
    assert.equal(pathMetrics[1].latencyMs.p50, 80);
});


test('summarizes sampled Docker container CPU and memory without inventing missing metrics', () => {
    assert.equal(summarizeContainerMetrics([]), null);
    const result = summarizeContainerMetrics([
        { cpuPercent: 20, memoryPercent: 40, memoryUsage: '200MiB / 1GiB' },
        { cpuPercent: 60, memoryPercent: 50, memoryUsage: '250MiB / 1GiB' },
        { cpuPercent: 40, memoryPercent: 45, memoryUsage: '225MiB / 1GiB' },
    ]);
    assert.equal(result.sampleCount, 3);
    assert.equal(result.cpuPercent.average, 40);
    assert.equal(result.cpuPercent.p95, 60);
    assert.equal(result.cpuPercent.max, 60);
    assert.equal(result.memoryPercent.max, 50);
    assert.equal(result.latestMemoryUsage, '225MiB / 1GiB');
});
