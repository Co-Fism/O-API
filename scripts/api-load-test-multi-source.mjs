#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isIP } from 'node:net';
import os from 'node:os';
import {
  parsePaths,
  summarizeStage,
  summarizeContainerMetrics,
  percentile,
} from './api-load-test.mjs';

const execFileAsync = promisify(execFile);
const scriptsDirectory = dirname(fileURLToPath(import.meta.url));

async function docker(args, options = {}) {
  const { stdout } = await execFileAsync('docker', args, {
    timeout: options.timeout ?? 30000,
    maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
    windowsHide: true,
    env: process.env,
  });
  return stdout.trim();
}

function parsePositiveInteger(value, name, fallback) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive safe integer`);
  }
  return parsed;
}

export function parseStageCooldownMs(value) {
  if (value === undefined || value === '') return 65_000;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 300_000) {
    throw new Error('STRESS_STAGE_COOLDOWN_MS must be an integer between 0 and 300000');
  }
  return parsed;
}

export function distributeConcurrency(totalConcurrency, sourceCount) {
  if (!Number.isSafeInteger(totalConcurrency) || totalConcurrency < 1 ||
      !Number.isSafeInteger(sourceCount) || sourceCount < 1) {
    throw new Error('Concurrency and source count must be positive integers');
  }
  const workers = Math.min(totalConcurrency, sourceCount);
  const base = Math.floor(totalConcurrency / workers);
  const remainder = totalConcurrency % workers;
  return Array.from({ length: workers }, (_, index) => base + (index < remainder ? 1 : 0));
}

export function parseDockerNetworks(value) {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Docker returned an invalid network attachment map');
  }
  return Object.keys(parsed).filter(name => parsed[name]?.IPAddress);
}

export function verifyUniqueSourceIps(workerResults) {
  const sourceIps = workerResults.map(worker => worker.sourceIp);
  if (sourceIps.some(address => typeof address !== 'string' || isIP(address) !== 4)) {
    throw new Error('Every Docker worker must report a valid IPv4 source address');
  }
  if (new Set(sourceIps).size !== sourceIps.length) {
    throw new Error('Docker workers did not receive unique source IP addresses; refusing to label this a multi-source test');
  }
  return sourceIps;
}

export function parseDockerCpuCapacity(hostConfig, fallbackCores = os.availableParallelism()) {
  const nanoCpus = Number(hostConfig?.NanoCpus);
  if (Number.isFinite(nanoCpus) && nanoCpus > 0) return nanoCpus / 1e9;
  const quota = Number(hostConfig?.CpuQuota);
  const period = Number(hostConfig?.CpuPeriod);
  if (Number.isFinite(quota) && quota > 0 && Number.isFinite(period) && period > 0) return quota / period;
  const cpuset = String(hostConfig?.CpusetCpus ?? '').trim();
  if (cpuset) {
    let count = 0;
    for (const token of cpuset.split(',')) {
      const match = /^(\d+)(?:-(\d+))?$/.exec(token.trim());
      if (!match) throw new Error('Docker returned an invalid CpusetCpus value');
      const first = Number(match[1]);
      const last = Number(match[2] ?? match[1]);
      if (last < first || last - first > 4096) throw new Error('Docker returned an unsafe CpusetCpus range');
      count += last - first + 1;
    }
    if (count > 0) return count;
  }
  const cpuCount = Number(hostConfig?.CpuCount);
  if (Number.isFinite(cpuCount) && cpuCount > 0) return cpuCount;
  if (!Number.isFinite(fallbackCores) || fallbackCores <= 0) {
    throw new Error('Unable to determine effective API container CPU capacity');
  }
  return fallbackCores;
}

export function summarizeDiagnosticSamples(samples) {
  if (!samples.length) return null;
  const eventLoop = samples.map(sample => sample.eventLoopLagP95Ms).filter(Number.isFinite);
  const mongo = samples.map(sample => sample.mongoPingLatencyMs).filter(Number.isFinite);
  const redis = samples.map(sample => sample.redisPingLatencyMs).filter(Number.isFinite);
  return {
    sampleCount: samples.length,
    eventLoopSampleCount: eventLoop.length,
    mongoSampleCount: mongo.length,
    redisSampleCount: redis.length,
    eventLoopLagP95Ms: eventLoop.length ? Number(percentile(eventLoop, 95).toFixed(3)) : null,
    mongoPingLatencyP95Ms: mongo.length ? Number(percentile(mongo, 95).toFixed(3)) : null,
    redisPingLatencyP95Ms: redis.length ? Number(percentile(redis, 95).toFixed(3)) : null,
  };
}

export function aggregateWorkerSamples(workerResults, totalConcurrency, paths) {
  const samples = workerResults.flatMap(worker => worker.samples);
  const elapsedMs = Math.max(...workerResults.map(worker => worker.elapsedMs));
  return {
    ...summarizeStage(samples, elapsedMs, totalConcurrency),
    pathMetrics: paths.map(path => ({
      path,
      ...summarizeStage(samples.filter(sample => sample.path === path), elapsedMs, totalConcurrency),
    })),
  };
}

async function readApiContainerMetrics(container) {
  const output = await docker([
    'stats', '--no-stream', '--format', '{{.CPUPerc}}|{{.MemPerc}}|{{.MemUsage}}', container,
  ], { timeout: 10000 });
  const [cpuText, memoryText, memoryUsage] = output.split('|');
  const cpuPercent = Number.parseFloat((cpuText ?? '').replace('%', ''));
  const memoryPercent = Number.parseFloat((memoryText ?? '').replace('%', ''));
  if (!Number.isFinite(cpuPercent) || !Number.isFinite(memoryPercent) || !memoryUsage) {
    throw new Error(`Docker stats returned an invalid sample for API container "${container}"`);
  }
  return {
    cpuPercent,
    memoryPercent,
    memoryUsage: memoryUsage.trim(),
    sampledAt: new Date().toISOString(),
  };
}

async function resolveNetwork(apiContainer, requestedNetwork) {
  const output = await docker(['inspect', '--format', '{{json .NetworkSettings.Networks}}', apiContainer]);
  const networks = parseDockerNetworks(output);
  if (requestedNetwork) {
    if (!networks.includes(requestedNetwork)) {
      throw new Error(`API container "${apiContainer}" is not attached to Docker network "${requestedNetwork}"`);
    }
    return requestedNetwork;
  }
  if (networks.length !== 1) {
    throw new Error(
      `API container must have exactly one Docker network for automatic worker placement; found ${networks.length}. Set STRESS_DOCKER_NETWORK explicitly.`,
    );
  }
  return networks[0];
}

function dockerTargetUrl(input, apiHost) {
  const target = new URL(input);
  if (['localhost', '127.0.0.1', '::1'].includes(target.hostname)) {
    target.hostname = apiHost;
  }
  target.username = '';
  target.password = '';
  target.search = '';
  target.hash = '';
  return target.toString().replace(/\/$/, '');
}

async function runWorker({ image, network, mount, config, workerId }) {
  const encoded = Buffer.from(JSON.stringify(config), 'utf8').toString('base64');
  const args = [
    'run', '--rm', '--network', network, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '--mount', `type=bind,source=${mount},target=/runner,readonly`,
    '--env', `STRESS_WORKER_CONFIG_B64=${encoded}`,
  ];
  if (process.env.STRESS_AUTHORIZATION) args.push('--env', 'STRESS_AUTHORIZATION');
  args.push(image, 'node', '/runner/api-load-test-worker.mjs');
  const output = await docker(args, { timeout: (config.durationSeconds + 90) * 1000, maxBuffer: 128 * 1024 * 1024 });
  let result;
  try {
    result = JSON.parse(output);
  } catch {
    throw new Error(`Worker ${workerId} returned invalid JSON`);
  }
  if (result.sourceId !== workerId || !result.sourceIp || !Number.isFinite(result.startSkewMs) || !Array.isArray(result.samples)) {
    throw new Error(`Worker ${workerId} did not report a verifiable source IP and samples`);
  }
  return result;
}

export async function runMultiSourceLoadTest(config) {
  const {
    baseUrl, paths, stages, durationSeconds, timeoutMs,
    sourceCount, apiContainer, workerImage, requestedNetwork, apiHost, stageCooldownMs = 65_000,
    metricsAuthorization, infraStatusKey,
  } = config;
  const network = await resolveNetwork(apiContainer, requestedNetwork);
  await docker(['image', 'inspect', workerImage], { timeout: 15000 });
  const hostConfig = JSON.parse(await docker(['inspect', '--format', '{{json .HostConfig}}', apiContainer]));
  const containerAvailableCores = Number(await docker([
    'exec', apiContainer, 'node', '-e',
    'process.stdout.write(String(require("node:os").availableParallelism()))',
  ]));
  const cpuCapacityCores = parseDockerCpuCapacity(hostConfig, containerAvailableCores);
  const cpuCapacitySource = Number(hostConfig?.NanoCpus) > 0 ||
    (Number(hostConfig?.CpuQuota) > 0 && Number(hostConfig?.CpuPeriod) > 0) ||
    Boolean(String(hostConfig?.CpusetCpus ?? '').trim()) ||
    Number(hostConfig?.CpuCount) > 0
      ? 'docker-host-config'
      : 'api-container-availableParallelism';
  const mount = scriptsDirectory.replace(/\\/g, '/');
  const results = [];

  for (const totalConcurrency of stages) {
    const cooldownBeforeStageMs = results.length > 0 ? stageCooldownMs : 0;
    if (cooldownBeforeStageMs > 0) await new Promise(resolve => setTimeout(resolve, cooldownBeforeStageMs));
    const allocations = distributeConcurrency(totalConcurrency, sourceCount);
    const startAtEpochMs = Date.now() + 10000;
    const apiSamples = [];
    const diagnosticSamples = [];
    let sampleInFlight = false;
    let diagnosticInFlight = false;
    let samplingError;
    let diagnosticError;
    let sampling = true;
    const sampleApi = async () => {
      if (!sampling || sampleInFlight) return;
      sampleInFlight = true;
      try {
        apiSamples.push(await readApiContainerMetrics(apiContainer));
      } catch (error) {
        samplingError ??= error;
      } finally {
        sampleInFlight = false;
      }
    };
    const diagnosticsEnabled = Boolean(metricsAuthorization && infraStatusKey);
    const sampleDiagnostics = async () => {
      if (!diagnosticsEnabled || !sampling || diagnosticInFlight) return;
      diagnosticInFlight = true;
      try {
        const response = await fetch(new URL('/status/metrics/load-test-sample', baseUrl), {
          method: 'GET',
          headers: {
            accept: 'application/json',
            authorization: metricsAuthorization,
            'x-infra-status-key': infraStatusKey,
            'user-agent': 'O-API-Load-Test-Metrics/1.0',
          },
          signal: AbortSignal.timeout(5000),
          redirect: 'manual',
        });
        if (!response.ok) throw new Error(`Protected metrics endpoint returned HTTP ${response.status}`);
        const sample = await response.json();
        if (!sample?.process || !sample?.dependencies) {
          throw new Error('Protected metrics endpoint returned an invalid diagnostic sample');
        }
        diagnosticSamples.push({
          eventLoopLagP95Ms: typeof sample.process.eventLoopLagP95Ms === 'number' && Number.isFinite(sample.process.eventLoopLagP95Ms) ? sample.process.eventLoopLagP95Ms : null,
          mongoPingLatencyMs: sample.dependencies.mongoPingLatencyMs === null ? null : Number(sample.dependencies.mongoPingLatencyMs),
          redisPingLatencyMs: sample.dependencies.redisPingLatencyMs === null ? null : Number(sample.dependencies.redisPingLatencyMs),
          sampledAt: sample.sampledAt,
        });
      } catch (error) {
        diagnosticError ??= error;
      } finally {
        diagnosticInFlight = false;
      }
    };
    const sampler = setInterval(() => {
      if (Date.now() < startAtEpochMs) return;
      void sampleApi();
      void sampleDiagnostics();
    }, 1000);
    let workerResults;
    try {
      workerResults = await Promise.all(allocations.map((concurrency, index) =>
        runWorker({
          image: workerImage,
          network,
          mount,
          workerId: index + 1,
          config: {
            sourceId: index + 1,
            baseUrl: dockerTargetUrl(baseUrl, apiHost),
            paths,
            concurrency,
            durationSeconds,
            timeoutMs,
            startAtEpochMs,
          },
        }),
      ));
    } finally {
      clearInterval(sampler);
      while (sampleInFlight || diagnosticInFlight) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await Promise.all([sampleApi(), sampleDiagnostics()]);
      sampling = false;
    }
    if (samplingError) throw new Error('API container metrics sampling failed', { cause: samplingError });
    if (diagnosticError) throw new Error('Protected API diagnostics sampling failed', { cause: diagnosticError });
    const sourceIps = verifyUniqueSourceIps(workerResults);
    const aggregate = aggregateWorkerSamples(workerResults, totalConcurrency, paths);
    const rawContainerMetrics = summarizeContainerMetrics(apiSamples);
    const containerMetrics = rawContainerMetrics ? {
      ...rawContainerMetrics,
      cpuCapacityCores,
      cpuCapacitySource,
      cpuUtilizationPercent: Number((rawContainerMetrics.cpuPercent.average / cpuCapacityCores).toFixed(2)),
      cpuP95UtilizationPercent: Number((rawContainerMetrics.cpuPercent.p95 / cpuCapacityCores).toFixed(2)),
      cpuMaxUtilizationPercent: Number((rawContainerMetrics.cpuPercent.max / cpuCapacityCores).toFixed(2)),
    } : null;
    const diagnostics = summarizeDiagnosticSamples(diagnosticSamples);
    const calibrationBlockers = [];
    if (!diagnosticsEnabled) calibrationBlockers.push('Set STRESS_METRICS_AUTHORIZATION and STRESS_INFRA_STATUS_KEY to collect protected API-process and dependency probes.');
    if (!diagnostics || diagnostics.eventLoopSampleCount < 3) calibrationBlockers.push('At least three stage-aligned event-loop lag samples are required.');
    if (!diagnostics || diagnostics.mongoSampleCount < 3) calibrationBlockers.push('At least three MongoDB ping latency samples are required.');
    if (!diagnostics || diagnostics.redisSampleCount < 3) calibrationBlockers.push('At least three Redis ping latency samples are required.');
    if (!containerMetrics || containerMetrics.sampleCount < 3) calibrationBlockers.push('At least three API-container resource samples are required.');
    if (containerMetrics && (containerMetrics.cpuUtilizationPercent > 100 || containerMetrics.memoryPercent.average > 100)) calibrationBlockers.push('Normalized API CPU or memory utilization is outside the valid 0-100% calibration range.');
    if (aggregate.successfulRequests === 0) calibrationBlockers.push('No successful 2xx requests were observed in this stage.');
    const workerStartSkews = workerResults.map(worker => worker.startSkewMs);
    if (Math.max(...workerStartSkews) - Math.min(...workerStartSkews) > 500 || Math.max(...workerStartSkews.map(Math.abs)) > 500) calibrationBlockers.push('Docker source workers did not start within a 500ms shared-stage synchronization window.');
    if (aggregate.throttledRate > 0.01) calibrationBlockers.push('Traffic Control throttling exceeded 1%; this stage is policy-limited, not a backend capacity sample.');
    if (aggregate.errorRate > 0.01) calibrationBlockers.push('Non-throttle error rate exceeded 1%; this stage is not a sustainable-capacity sample.');
    const calibrationReady = calibrationBlockers.length === 0;
    const calibrationSample = calibrationReady ? {
      concurrency: totalConcurrency,
      throughputRps: aggregate.successfulRps,
      p95LatencyMs: aggregate.latencyMs.p95,
      errorRate: aggregate.errorRate,
      throttledRate: aggregate.throttledRate,
      cpuUtilizationPercent: containerMetrics.cpuUtilizationPercent,
      memoryUtilizationPercent: containerMetrics.memoryPercent.average,
      eventLoopLagP95Ms: diagnostics.eventLoopLagP95Ms,
      mongoP95LatencyMs: diagnostics.mongoPingLatencyP95Ms,
      redisP95LatencyMs: diagnostics.redisPingLatencyP95Ms,
    } : null;
    results.push({
      ...aggregate,
      cooldownBeforeStageMs,
      sourceCount: workerResults.length,
      sources: workerResults.map(worker => ({
        sourceId: worker.sourceId,
        sourceIp: worker.sourceIp,
        concurrency: worker.concurrency,
        startSkewMs: worker.startSkewMs,
        requests: worker.samples.length,
      })),
      containerMetrics,
      eventLoopMetrics: diagnostics ? {
        sampleCount: diagnostics.eventLoopSampleCount,
        lagP95Ms: diagnostics.eventLoopLagP95Ms,
      } : null,
      dependencyMetrics: diagnostics ? {
        sampleCount: diagnostics.sampleCount,
        mongoPingLatencyP95Ms: diagnostics.mongoPingLatencyP95Ms,
        mongoSampleCount: diagnostics.mongoSampleCount,
        redisPingLatencyP95Ms: diagnostics.redisPingLatencyP95Ms,
        redisSampleCount: diagnostics.redisSampleCount,
      } : null,
      calibrationReady,
      calibrationSample,
      calibrationBlockers,
    });
  }

  return {
    target: dockerTargetUrl(baseUrl, apiHost),
    paths,
    method: 'GET',
    mode: 'docker-multi-source',
    dockerNetwork: network,
    apiContainer,
    workerImage,
    requestedSourceCount: sourceCount,
    durationSecondsPerStage: durationSeconds,
    stageCooldownMs,
    timeoutMs,
    stages: results,
    generatedAt: new Date().toISOString(),
  };
}

async function main() {
  const baseUrl = process.env.STRESS_BASE_URL;
  if (!baseUrl) throw new Error('STRESS_BASE_URL is required');
  const parsed = new URL(baseUrl);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('STRESS_BASE_URL must be an HTTP(S) URL without embedded credentials');
  }
  const maxConcurrency = parsePositiveInteger(process.env.STRESS_MAX_CONCURRENCY, 'STRESS_MAX_CONCURRENCY', 100);
  if (maxConcurrency > 200) throw new Error('STRESS_MAX_CONCURRENCY cannot exceed 200');
  const stages = (process.env.STRESS_STAGES ?? '2,4,8').split(',')
    .map(value => parsePositiveInteger(value.trim(), 'STRESS_STAGES item', 1));
  if (stages.some((value, index) => value > maxConcurrency || (index > 0 && value <= stages[index - 1]))) {
    throw new Error('STRESS_STAGES must be strictly increasing and not exceed STRESS_MAX_CONCURRENCY');
  }
  const sourceCount = parsePositiveInteger(process.env.STRESS_SOURCE_COUNT, 'STRESS_SOURCE_COUNT', 3);
  if (sourceCount > 16) throw new Error('STRESS_SOURCE_COUNT cannot exceed 16');
  if (stages.length > 9) throw new Error('STRESS_STAGES cannot contain more than 9 stages per run; the per-IP hourly safety budget must remain available.');
  const stageCooldownMs = parseStageCooldownMs(process.env.STRESS_STAGE_COOLDOWN_MS);
  const paths = parsePaths(process.env.STRESS_TEST_PATHS);
  const report = await runMultiSourceLoadTest({
    baseUrl: parsed.toString(),
    paths,
    stages,
    durationSeconds: parsePositiveInteger(process.env.STRESS_DURATION_SECONDS, 'STRESS_DURATION_SECONDS', 15),
    timeoutMs: parsePositiveInteger(process.env.STRESS_TIMEOUT_MS, 'STRESS_TIMEOUT_MS', 10000),
    sourceCount,
    stageCooldownMs,
    apiContainer: process.env.STRESS_DOCKER_API_CONTAINER?.trim() || 'shop-api',
    workerImage: process.env.STRESS_DOCKER_WORKER_IMAGE?.trim() || 'node:22-slim',
    requestedNetwork: process.env.STRESS_DOCKER_NETWORK?.trim() || undefined,
    apiHost: process.env.STRESS_DOCKER_API_HOST?.trim() || 'api',
    metricsAuthorization: process.env.STRESS_METRICS_AUTHORIZATION?.trim() || undefined,
    infraStatusKey: process.env.STRESS_INFRA_STATUS_KEY || undefined,
  });
  const output = JSON.stringify(report, null, 2);
  console.log(output);
  const reportFile = process.env.STRESS_REPORT_FILE;
  if (reportFile) {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { dirname: getDirname } = await import('node:path');
    await mkdir(getDirname(reportFile), { recursive: true });
    await writeFile(reportFile, output + '\n', 'utf8');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error('[api-load-test-multi-source] failed:', error);
    process.exitCode = 1;
  });
}
