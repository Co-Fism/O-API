import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePaths, percentile, summarizeStage, summarizeContainerMetrics } from '../scripts/api-load-test.mjs';
import { distributeConcurrency, parseStageCooldownMs, parseDockerNetworks, aggregateWorkerSamples, verifyUniqueSourceIps, parseDockerCpuCapacity, summarizeDiagnosticSamples } from '../scripts/api-load-test-multi-source.mjs';
import { readFileSync } from 'node:fs';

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

test('distributes total concurrency across distinct Docker source workers without losing requests', () => {
    assert.deepEqual(distributeConcurrency(8, 3), [3, 3, 2]);
    assert.deepEqual(distributeConcurrency(2, 5), [1, 1]);
    assert.deepEqual(distributeConcurrency(7, 1), [7]);
    assert.throws(() => distributeConcurrency(0, 2), /positive integers/i);
  });
  
test('parses only Docker networks with assigned container IP addresses', () => {
    assert.deepEqual(parseDockerNetworks({
      'o-api_default': { IPAddress: '172.20.0.2' },
      'unused': { IPAddress: '' },
    }), ['o-api_default']);
    assert.deepEqual(parseDockerNetworks('{"network-a":{"IPAddress":"172.18.0.2"}}'), ['network-a']);
    assert.throws(() => parseDockerNetworks('[]'), /invalid network/i);
  });

test('aggregates raw samples from independent source IP workers before calculating percentiles', () => {
    const result = aggregateWorkerSamples([
      {
        sourceId: 1, sourceIp: '172.20.0.10', elapsedMs: 1000,
        samples: [
          { path: '/addresses/v2', status: 200, durationMs: 10 },
          { path: '/addresses/v2', status: 429, durationMs: 20 },
        ],
      },
      {
        sourceId: 2, sourceIp: '172.20.0.11', elapsedMs: 1100,
        samples: [
          { path: '/users/me', status: 200, durationMs: 30 },
          { path: '/users/me', status: 503, durationMs: 40 },
        ],
      },
    ], 2, ['/addresses/v2', '/users/me']);

    assert.equal(result.requests, 4);
    assert.equal(result.successfulRequests, 2);
    assert.equal(result.throttledRequests, 1);
    assert.equal(result.serverErrorRequests, 1);
    assert.equal(result.latencyMs.p95, 40);
    assert.equal(result.pathMetrics[0].successfulRequests, 1);
    assert.equal(result.pathMetrics[0].throttledRequests, 1);
    assert.equal(result.pathMetrics[1].serverErrorRequests, 1);
  });

test('refuses multi-source reports when Docker worker addresses are missing or duplicated', () => {
    assert.deepEqual(verifyUniqueSourceIps([
      { sourceIp: '172.20.0.10' },
      { sourceIp: '172.20.0.11' },
    ]), ['172.20.0.10', '172.20.0.11']);
    assert.throws(() => verifyUniqueSourceIps([
      { sourceIp: '172.20.0.10' },
      { sourceIp: '172.20.0.10' },
    ]), /unique source IP/i);
    assert.throws(() => verifyUniqueSourceIps([
      { sourceIp: null },
    ]), /valid IPv4/i);
  });

test('normalizes Docker CPU percentages against the API container CPU capacity', () => {
    assert.equal(parseDockerCpuCapacity({ NanoCpus: 2_000_000_000 }, 16), 2);
    assert.equal(parseDockerCpuCapacity({ CpuQuota: 150000, CpuPeriod: 100000 }, 16), 1.5);
    assert.equal(parseDockerCpuCapacity({ CpusetCpus: '0-2,5' }, 16), 4);
    assert.equal(parseDockerCpuCapacity({}, 16), 16);
    assert.throws(() => parseDockerCpuCapacity({ CpusetCpus: '3-1' }, 16), /unsafe/i);
  });

test('summarizes stage-aligned event-loop, MongoDB and Redis diagnostic probes without filling missing values', () => {
    const result = summarizeDiagnosticSamples([
      { eventLoopLagP95Ms: 2, mongoPingLatencyMs: 3, redisPingLatencyMs: 1 },
      { eventLoopLagP95Ms: 4, mongoPingLatencyMs: 5, redisPingLatencyMs: 2 },
      { eventLoopLagP95Ms: 3, mongoPingLatencyMs: null, redisPingLatencyMs: 3 },
    ]);
    assert.equal(result.sampleCount, 3);
    assert.equal(result.eventLoopSampleCount, 3);
    assert.equal(result.mongoSampleCount, 2);
    assert.equal(result.redisSampleCount, 3);
    assert.equal(result.eventLoopLagP95Ms, 4);
    assert.equal(result.mongoPingLatencyP95Ms, 5);
    assert.equal(result.redisPingLatencyP95Ms, 3);
    assert.equal(summarizeDiagnosticSamples([]), null);
  });

test('live load-test metrics endpoint is protected by privileged role, JWT guard and infrastructure key', () => {
    const source = readFileSync(new URL('../src/Shared/Monitoring/InfrastructureStatus.controller.ts', import.meta.url), 'utf8');
    const endpoint = source.slice(source.indexOf("@Get('metrics/load-test-sample')"), source.indexOf("@Get('metrics')"));
    assert.match(endpoint, /@UseGuards\(JwtAuthGuard, RolesGuard, InfrastructureMetricsAccessGuard\)/);
    assert.match(endpoint, /@Roles\(UserRole\.ADMIN, UserRole\.DEVELOPER\)/);
    assert.match(endpoint, /@ApiHeader\(\{ name: 'x-infra-status-key', required: true \}\)/);
    assert.match(endpoint, /this\.assertInfraStatusKey\(suppliedKey\)/);
    assert.match(endpoint, /this\.status\.getLoadTestSample\(\)/);
  });


test('multi-source runner defaults to a minute-window cooldown and validates overrides', () => {
    assert.equal(parseStageCooldownMs(undefined), 65_000);
    assert.equal(parseStageCooldownMs('0'), 0);
    assert.equal(parseStageCooldownMs('120000'), 120_000);
    assert.throws(() => parseStageCooldownMs('-1'), /between 0 and 300000/i);
    assert.throws(() => parseStageCooldownMs('300001'), /between 0 and 300000/i);
    assert.throws(() => parseStageCooldownMs('1.5'), /between 0 and 300000/i);
});
