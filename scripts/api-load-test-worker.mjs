#!/usr/bin/env node
import os from 'node:os';
import { runLoadTest } from './api-load-test.mjs';

function sourceIPv4() {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address;
    }
  }
  return null;
}

async function main() {
  const encoded = process.env.STRESS_WORKER_CONFIG_B64;
  if (!encoded) throw new Error('STRESS_WORKER_CONFIG_B64 is required');
  const config = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  const waitMs = Number(config.startAtEpochMs) - Date.now();
  if (Number.isFinite(waitMs) && waitMs > 0) {
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }

  const startedAtEpochMs = Date.now();
  const startSkewMs = startedAtEpochMs - Number(config.startAtEpochMs);
  const report = await runLoadTest({
    baseUrl: config.baseUrl,
    paths: config.paths,
    stages: [config.concurrency],
    durationSeconds: config.durationSeconds,
    timeoutMs: config.timeoutMs,
    headers: {
      accept: 'application/json',
      'user-agent': 'O-API-Multi-Source-Load-Test/1.0',
      ...(process.env.STRESS_AUTHORIZATION
        ? { authorization: process.env.STRESS_AUTHORIZATION }
        : {}),
    },
    includeRawSamples: true,
  });
  const stage = report.stages[0];
  if (!stage || !Array.isArray(stage.samples)) {
    throw new Error('Worker did not produce its raw stage samples');
  }
  process.stdout.write(JSON.stringify({
    sourceId: config.sourceId,
    sourceIp: sourceIPv4(),
    startedAtEpochMs,
    startSkewMs,
    concurrency: config.concurrency,
    elapsedMs: stage.elapsedMs,
    samples: stage.samples,
  }));
}

main().catch(error => {
  process.stderr.write(`[api-load-test-worker] ${error instanceof Error ? error.message : 'unknown failure'}\n`);
  process.exitCode = 1;
});
