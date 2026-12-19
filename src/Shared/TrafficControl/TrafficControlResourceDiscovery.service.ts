import { readFileSync, statfsSync } from 'node:fs';
import { cpus, totalmem, freemem } from 'node:os';
import { Injectable } from '@nestjs/common';

export interface TrafficControlResourceProfile {
  readonly cpuCores: number;
  readonly memoryLimitBytes: number;
  readonly memoryAvailableBytes: number;
  readonly diskAvailableBytes: number;
  readonly capacityFactor: number;
  readonly detectedAt: string;
  readonly source: 'container-cgroup' | 'host-fallback';
}

const GIB = 1024 ** 3;
function wholeGiB(bytes: number): string { return String(Math.floor(Math.max(0, bytes) / GIB)); }

/** Compact startup signature. Network capacity is deliberately N/A until measured by a trusted source. */
export function formatTrafficControlStartupCode(
  profile: TrafficControlResourceProfile,
  redisHealthy: boolean,
  policyCount: number,
): string {
  const cpu = Number.isInteger(profile.cpuCores) ? String(profile.cpuCores) : profile.cpuCores.toFixed(1);
  const resources = `${cpu}C${wholeGiB(profile.memoryLimitBytes)}GBM${wholeGiB(profile.diskAvailableBytes)}GBD`;
  const redis = redisHealthy ? 'R1' : 'R0';
  const policies = Number.isSafeInteger(policyCount) && policyCount > 0 ? `P${policyCount}` : 'P0';
  const healthy = redisHealthy && policyCount > 0;
  return `${resources}-NETNA-${redis}-${policies}-${healthy ? 'OK' : 'DEGRADED'}`;
}

function readPositiveNumber(path: string): number | undefined {
  try {
    const value = readFileSync(path, 'utf8').trim();
    if (value === 'max' || value === '') return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  } catch { return undefined; }
}

/** Parses Linux cpuset syntax (for example "0-3,6,8-9") without assuming contiguous CPUs. */
export function parseCpuSet(value: string): number {
  const text = value.trim();
  if (!text) return 0;
  const cpus = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!match) return 0;
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last < first || last - first > 4096) return 0;
    for (let cpu = first; cpu <= last; cpu += 1) cpus.add(cpu);
  }
  return cpus.size;
}

function readCpuSet(): number | undefined {
  for (const path of [
    '/sys/fs/cgroup/cpuset.cpus.effective',
    '/sys/fs/cgroup/cpuset/cpuset.cpus',
  ]) {
    try {
      const count = parseCpuSet(readFileSync(path, 'utf8'));
      if (count > 0) return count;
    } catch { /* try the next cgroup layout */ }
  }
  return undefined;
}

function readMemory(): { limit?: number; current?: number } {
  const limit = readPositiveNumber('/sys/fs/cgroup/memory.max');
  const current = readPositiveNumber('/sys/fs/cgroup/memory.current');
  if (limit !== undefined) return { limit, ...(current === undefined ? {} : { current }) };

  const legacyLimit = readPositiveNumber('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  const legacyCurrent = readPositiveNumber('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  if (legacyLimit !== undefined && legacyLimit < totalmem() * 4) {
    return { limit: legacyLimit, ...(legacyCurrent === undefined ? {} : { current: legacyCurrent }) };
  }
  // An unlimited cgroup can still expose its current usage. Keep that measurement,
  // but do not misrepresent the host-visible memory total as a hard container limit.
  return current === undefined ? {} : { current };
}

function readCpuQuota(): number | undefined {
  try {
    const [quotaText, periodText] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/);
    const quota = Number(quotaText), period = Number(periodText);
    if (quotaText !== 'max' && quota > 0 && period > 0) return Math.max(0.1, quota / period);
  } catch { /* cgroup v2 unavailable */ }
  try {
    const quota = Number(readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8').trim());
    const period = Number(readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8').trim());
    if (quota > 0 && period > 0) return Math.max(0.1, quota / period);
  } catch { /* cgroup v1 unavailable */ }
  return undefined;
}

function readMountedDiskAvailability(): number {
  let minimum = Number.POSITIVE_INFINITY;
  const seen = new Set<string>();
  for (const mount of ['/data', '/app', '/']) {
    try {
      const stats = statfsSync(mount);
      const identity = `${stats.blocks}:${stats.bsize}:${stats.bavail}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      minimum = Math.min(minimum, Number(stats.bavail) * Number(stats.bsize));
    } catch { /* optional mount */ }
  }
  return Number.isFinite(minimum) ? Math.max(0, minimum) : 0;
}

/**
 * Read-only cgroup v1/v2 and mounted-filesystem discovery.
 * CPU quota is preferred; an effective cpuset is the fallback when the
 * container has no quota. Unbounded memory is reported as host-visible RAM,
 * not falsely described as a hard memory limit.
 */
@Injectable()
export class TrafficControlResourceDiscovery {
  discover(): TrafficControlResourceProfile {
    const memory = readMemory();
    const cpuQuota = readCpuQuota();
    const cpuSet = readCpuSet();
    const visibleCpuCount = cpus().length;
    const cpuCores = Math.max(0.1, Math.min(visibleCpuCount, cpuQuota ?? cpuSet ?? visibleCpuCount));
    const memoryLimitBytes = memory.limit ?? totalmem();
    const memoryAvailableBytes = Math.max(0, Math.min(
      memory.current === undefined ? freemem() : memoryLimitBytes - memory.current,
      freemem(),
    ));
    const cpuFactor = Math.floor(cpuCores / 2);
    const memoryFactor = Math.floor(memoryAvailableBytes / (2 * GIB));
    const capacityFactor = Math.max(1, Math.min(8, cpuFactor, memoryFactor || 1));
    const hasContainerConstraint = cpuQuota !== undefined || cpuSet !== undefined || memory.limit !== undefined;
    return Object.freeze({
      cpuCores: Number(cpuCores.toFixed(2)),
      memoryLimitBytes,
      memoryAvailableBytes,
      diskAvailableBytes: readMountedDiskAvailability(),
      capacityFactor,
      detectedAt: new Date().toISOString(),
      source: hasContainerConstraint ? 'container-cgroup' : 'host-fallback',
    });
  }
}
