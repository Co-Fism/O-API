#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isIP } from 'node:net';
import {
  parsePaths,
  summarizeStage,
  summarizeContainerMetrics,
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
    'run', '--rm', '--network', network,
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
  if (result.sourceId !== workerId || !result.sourceIp || !Array.isArray(result.samples)) {
    throw new Error(`Worker ${workerId} did not report a verifiable source IP and samples`);
  }
  return result;
}

export async function runMultiSourceLoadTest(config) {
  const {
    baseUrl, paths, stages, durationSeconds, timeoutMs,
    sourceCount, apiContainer, workerImage, requestedNetwork, apiHost,
  } = config;
  const network = await resolveNetwork(apiContainer, requestedNetwork);
  await docker(['image', 'inspect', workerImage], { timeout: 15000 });
  const mount = scriptsDirectory.replace(/\\/g, '/');
  const results = [];

  for (const totalConcurrency of stages) {
    const allocations = distributeConcurrency(totalConcurrency, sourceCount);
    const startAtEpochMs = Date.now() + 5000;
    const apiSamples = [];
    let sampleInFlight = false;
    let samplingError;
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
    await sampleApi();
    const sampler = setInterval(() => { void sampleApi(); }, 1000);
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
      await sampleApi();
      sampling = false;
    }
    if (samplingError) throw new Error('API container metrics sampling failed', { cause: samplingError });
    const sourceIps = verifyUniqueSourceIps(workerResults);
    const aggregate = aggregateWorkerSamples(workerResults, totalConcurrency, paths);
    results.push({
      ...aggregate,
      sourceCount: workerResults.length,
      sources: workerResults.map(worker => ({
        sourceId: worker.sourceId,
        sourceIp: worker.sourceIp,
        concurrency: worker.concurrency,
        requests: worker.samples.length,
      })),
      containerMetrics: summarizeContainerMetrics(apiSamples),
      dependencyMetrics: null,
      eventLoopMetrics: null,
      calibrationReady: false,
      calibrationBlockers: [
        'Event-loop lag P95 is not yet collected per stage.',
        'MongoDB command P95 is not yet collected per stage.',
        'Redis command P95 is not yet collected per stage.',
      ],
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
  const paths = parsePaths(process.env.STRESS_TEST_PATHS);
  const report = await runMultiSourceLoadTest({
    baseUrl: parsed.toString(),
    paths,
    stages,
    durationSeconds: parsePositiveInteger(process.env.STRESS_DURATION_SECONDS, 'STRESS_DURATION_SECONDS', 15),
    timeoutMs: parsePositiveInteger(process.env.STRESS_TIMEOUT_MS, 'STRESS_TIMEOUT_MS', 10000),
    sourceCount,
    apiContainer: process.env.STRESS_DOCKER_API_CONTAINER?.trim() || 'shop-api',
    workerImage: process.env.STRESS_DOCKER_WORKER_IMAGE?.trim() || 'node:22-slim',
    requestedNetwork: process.env.STRESS_DOCKER_NETWORK?.trim() || undefined,
    apiHost: process.env.STRESS_DOCKER_API_HOST?.trim() || 'api',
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
