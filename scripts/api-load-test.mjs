#!/usr/bin/env node
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function parsePaths(value) {
    const paths = String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    if (!paths.length) throw new Error('STRESS_TEST_PATHS must contain at least one explicitly approved GET path');
    for (const path of paths) {
        if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
            throw new Error(`Invalid stress path "${path}". Paths must be relative to STRESS_BASE_URL and start with one slash.`);
        }
        const parsed = new URL(path, 'http://stress.invalid');
        if (parsed.origin !== 'http://stress.invalid') throw new Error('External URLs are not allowed in STRESS_TEST_PATHS');
    }
    return paths;
}

export function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[Math.max(0, index)];
}

export function summarizeStage(samples, elapsedMs, concurrency) {
    const latencies = samples.map((sample) => sample.durationMs);
    const statusCounts = {};
    let successful = 0;
    let redirects = 0;
    let clientErrors = 0;
    let serverErrors = 0;
    let throttled = 0;
    let networkErrors = 0;

    for (const sample of samples) {
        if (sample.status === null) {
            networkErrors += 1;
            statusCounts.network_error = (statusCounts.network_error ?? 0) + 1;
            continue;
        }
        statusCounts[sample.status] = (statusCounts[sample.status] ?? 0) + 1;
        if (sample.status >= 200 && sample.status < 300) successful += 1;
        else if (sample.status >= 300 && sample.status < 400) redirects += 1;
        else if (sample.status === 429) throttled += 1;
        else if (sample.status >= 400 && sample.status < 500) clientErrors += 1;
        else if (sample.status >= 500) serverErrors += 1;
    }

    const requests = samples.length;
    const rate = (count) => requests ? Number((count / requests).toFixed(4)) : 0;
    const rps = (count) => Number((count / (elapsedMs / 1000)).toFixed(2));
    return {
        concurrency,
        requests,
        elapsedMs: Math.round(elapsedMs),
        throughputRps: rps(requests),
        successfulRequests: successful,
        successfulRps: rps(successful),
        successRate: rate(successful),
        throttledRequests: throttled,
        throttledRate: rate(throttled),
        redirectRequests: redirects,
        clientErrorRequests: clientErrors,
        serverErrorRequests: serverErrors,
        networkErrorRequests: networkErrors,
        errorRate: rate(clientErrors + serverErrors + networkErrors),
        statusCounts,
        latencyMs: {
            min: latencies.length ? Number(Math.min(...latencies).toFixed(2)) : 0,
            p50: Number(percentile(latencies, 50).toFixed(2)),
            p95: Number(percentile(latencies, 95).toFixed(2)),
            p99: Number(percentile(latencies, 99).toFixed(2)),
            max: latencies.length ? Number(Math.max(...latencies).toFixed(2)) : 0,
        },
    };
}


async function readDockerContainerMetrics(container) {
    const { stdout } = await execFileAsync('docker', [
        'stats', '--no-stream', '--format', '{{.CPUPerc}}|{{.MemPerc}}|{{.MemUsage}}', container,
    ], { timeout: 5000, windowsHide: true });
    const [cpuText, memoryText, memoryUsage] = stdout.trim().split('|');
    const cpuPercent = Number.parseFloat(cpuText?.replace('%', '') ?? '');
    const memoryPercent = Number.parseFloat(memoryText?.replace('%', '') ?? '');
    if (!Number.isFinite(cpuPercent) || !Number.isFinite(memoryPercent) || !memoryUsage) {
        throw new Error(`Docker stats returned an invalid sample for container "${container}"`);
    }
    return { cpuPercent, memoryPercent, memoryUsage: memoryUsage.trim(), sampledAt: new Date().toISOString() };
}

export function summarizeContainerMetrics(samples) {
    if (!samples.length) return null;
    const cpu = samples.map((sample) => sample.cpuPercent);
    const memory = samples.map((sample) => sample.memoryPercent);
    return {
        sampleCount: samples.length,
        cpuPercent: {
            average: Number((cpu.reduce((sum, value) => sum + value, 0) / cpu.length).toFixed(2)),
            p95: Number(percentile(cpu, 95).toFixed(2)),
            max: Number(Math.max(...cpu).toFixed(2)),
        },
        memoryPercent: {
            average: Number((memory.reduce((sum, value) => sum + value, 0) / memory.length).toFixed(2)),
            p95: Number(percentile(memory, 95).toFixed(2)),
            max: Number(Math.max(...memory).toFixed(2)),
        },
        latestMemoryUsage: samples.at(-1)?.memoryUsage ?? null,
    };
}

async function runWorker({ baseUrl, paths, deadline, workerId, timeoutMs, headers, samples }) {
    let requestIndex = 0;
    while (performance.now() < deadline) {
        const path = paths[(workerId + requestIndex) % paths.length];
        requestIndex += 1;
        const startedAt = performance.now();
        let status = null;
        let error = null;
        try {
            const response = await fetch(new URL(path, baseUrl), {
                method: 'GET',
                headers,
                signal: AbortSignal.timeout(timeoutMs),
                redirect: 'manual',
            });
            status = response.status;
            await response.arrayBuffer();
        } catch (cause) {
            error = cause?.name ?? 'RequestError';
        }
        samples.push({ path, status, error, durationMs: performance.now() - startedAt });
    }
}

export export async function runLoadTest(config) {
    const { baseUrl, paths, stages, durationSeconds, timeoutMs, headers, dockerContainer, includeRawSamples = false } = config;
    const results = [];
    for (const concurrency of stages) {
        const samples = [];
        const containerSamples = [];
        const startedAt = performance.now();
        const deadline = startedAt + durationSeconds * 1000;
        let sampling = true;
        let sampleInFlight = false;
        let samplingError;
        const sampleContainer = async () => {
            if (!dockerContainer || sampleInFlight || !sampling) return;
            sampleInFlight = true;
            try {
                containerSamples.push(await readDockerContainerMetrics(dockerContainer));
            } catch (error) {
                samplingError ??= error;
            } finally {
                sampleInFlight = false;
            }
        };
        if (dockerContainer) await sampleContainer();
        const sampler = dockerContainer ? setInterval(() => { void sampleContainer(); }, 1000) : null;
        try {
            await Promise.all(Array.from({ length: concurrency }, (_, workerId) =>
                runWorker({ baseUrl, paths, deadline, workerId, timeoutMs, headers, samples })));
        } finally {
            sampling = false;
            if (sampler) clearInterval(sampler);
            if (dockerContainer) {
                sampleInFlight = false;
                containerSamples.push(await readDockerContainerMetrics(dockerContainer));
            }
        }
        if (samplingError) throw new Error('Docker container metrics sampling failed.', { cause: samplingError });
        const elapsedMs = performance.now() - startedAt;
        results.push({
            ...summarizeStage(samples, elapsedMs, concurrency),
            containerMetrics: summarizeContainerMetrics(containerSamples),
            pathMetrics: paths.map((path) => ({
                path,
                ...summarizeStage(samples.filter((sample) => sample.path === path), elapsedMs, concurrency),
            })),
            ...(includeRawSamples ? {
                samples: samples.map(sample => ({
                    path: sample.path,
                    status: sample.status,
                    error: sample.error,
                    durationMs: Number(sample.durationMs.toFixed(3)),
                })),
            } : {}),
        });
    }
    return {
        target: new URL(baseUrl).origin,
        paths,
        method: 'GET',
        durationSecondsPerStage: durationSeconds,
        timeoutMs,
        stages: results,
        generatedAt: new Date().toISOString(),
    };
}

function parsePositiveInteger(value, name, fallback) {
    if (value === undefined || value === '') return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
    return parsed;
}

async function main() {
    const baseUrl = process.env.STRESS_BASE_URL;
    if (!baseUrl) throw new Error('STRESS_BASE_URL is required; point this test at a dedicated staging environment');
    const parsedBase = new URL(baseUrl);
    if (!['http:', 'https:'].includes(parsedBase.protocol)) throw new Error('STRESS_BASE_URL must use HTTP or HTTPS');
    if (parsedBase.username || parsedBase.password) throw new Error('Do not put credentials in STRESS_BASE_URL; use STRESS_AUTHORIZATION');
    const paths = parsePaths(process.env.STRESS_TEST_PATHS);
    const maxConcurrency = parsePositiveInteger(process.env.STRESS_MAX_CONCURRENCY, 'STRESS_MAX_CONCURRENCY', 100);
    if (maxConcurrency > 200) throw new Error('STRESS_MAX_CONCURRENCY cannot exceed the hard safety ceiling of 200');
    const stageValues = (process.env.STRESS_STAGES ?? '10,25,50,100').split(',').map((value) => parsePositiveInteger(value.trim(), 'STRESS_STAGES item', 1));
    if (stageValues.some((value, index) => value > maxConcurrency || (index > 0 && value <= stageValues[index - 1]))) {
        throw new Error('STRESS_STAGES must be strictly increasing and not exceed STRESS_MAX_CONCURRENCY');
    }
    const dockerContainer = process.env.STRESS_DOCKER_CONTAINER?.trim() || undefined;
    if (dockerContainer && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(dockerContainer)) {
        throw new Error('STRESS_DOCKER_CONTAINER must be a plain Docker container name or ID');
    }
    const headers = { accept: 'application/json', 'user-agent': 'O-API-Load-Test/1.0' };
    if (process.env.STRESS_AUTHORIZATION) headers.authorization = process.env.STRESS_AUTHORIZATION;
    const report = await runLoadTest({
        baseUrl: parsedBase.toString(),
        paths,
        stages: stageValues,
        durationSeconds: parsePositiveInteger(process.env.STRESS_DURATION_SECONDS, 'STRESS_DURATION_SECONDS', 15),
        timeoutMs: parsePositiveInteger(process.env.STRESS_TIMEOUT_MS, 'STRESS_TIMEOUT_MS', 10000),
        headers,
        dockerContainer,
    });
    const output = JSON.stringify(report, null, 2);
    console.log(output);
    const reportFile = process.env.STRESS_REPORT_FILE;
    if (reportFile) {
        await mkdir(dirname(reportFile), { recursive: true });
        await writeFile(reportFile, output + '\n', 'utf8');
    }

    const maxErrorRate = Number(process.env.STRESS_MAX_ERROR_RATE ?? 0);
    const maxP95Ms = Number(process.env.STRESS_MAX_P95_MS ?? 0);
    if (maxErrorRate > 0 && report.stages.some((stage) => stage.errorRate > maxErrorRate)) {
        throw new Error(`Observed non-throttle error rate exceeded STRESS_MAX_ERROR_RATE=${maxErrorRate}`);
    }
    if (maxP95Ms > 0 && report.stages.some((stage) => stage.latencyMs.p95 > maxP95Ms)) {
        throw new Error(`Observed P95 latency exceeded STRESS_MAX_P95_MS=${maxP95Ms}`);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch((error) => {
        console.error('[api-load-test] failed:', error);
        process.exitCode = 1;
    });
}
