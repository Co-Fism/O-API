export interface TrafficControlCapacitySample {
  readonly concurrency: number;
  readonly throughputRps: number;
  readonly p95LatencyMs: number;
  readonly errorRate: number;
  readonly throttledRate: number;
  readonly cpuUtilizationPercent: number;
  readonly memoryUtilizationPercent: number;
  readonly eventLoopLagP95Ms: number;
  readonly mongoP95LatencyMs: number;
  readonly redisP95LatencyMs: number;
}

export interface TrafficControlCapacityThresholds {
  readonly maxP95LatencyMs: number;
  readonly maxErrorRate: number;
  readonly maxThrottledRate: number;
  readonly maxCpuUtilizationPercent: number;
  readonly maxMemoryUtilizationPercent: number;
  readonly maxEventLoopLagP95Ms: number;
  readonly maxMongoP95LatencyMs: number;
  readonly maxRedisP95LatencyMs: number;
}

export interface TrafficControlCapacityCalibration {
  readonly status: 'saturation-observed' | 'no-saturation-observed';
  readonly sampleCount: number;
  readonly saturationConcurrency: number | null;
  readonly sustainableThroughputRps: number | null;
  readonly recommendedThroughputRps: number | null;
  readonly headroomFactor: number;
  readonly limitingSignals: readonly string[];
}

const DEFAULT_THRESHOLDS: TrafficControlCapacityThresholds = Object.freeze({
  maxP95LatencyMs: 500,
  maxErrorRate: 0.01,
  maxThrottledRate: 0.01,
  maxCpuUtilizationPercent: 85,
  maxMemoryUtilizationPercent: 90,
  maxEventLoopLagP95Ms: 100,
  maxMongoP95LatencyMs: 150,
  maxRedisP95LatencyMs: 30,
});

/**
 * Pure analysis of explicitly collected staging/offline load-test samples.
 * It never generates traffic, persists results, or changes live policies.
 */
export function analyzeTrafficControlCapacity(
  samples: readonly TrafficControlCapacitySample[],
  options: {
    readonly headroomFactor?: number;
    readonly thresholds?: Partial<TrafficControlCapacityThresholds>;
  } = {},
): TrafficControlCapacityCalibration {
  const headroomFactor = options.headroomFactor ?? 0.65;
  if (!Number.isFinite(headroomFactor) || headroomFactor <= 0 || headroomFactor >= 1) {
    throw new Error('Traffic Control calibration headroom must be between 0 and 1.');
  }
  if (samples.length < 3) throw new Error('At least three load-test samples are required.');
  const thresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds };
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    if (!sample ||
        !Number.isSafeInteger(sample.concurrency) || sample.concurrency < 1 ||
        !Number.isFinite(sample.throughputRps) || sample.throughputRps < 0 ||
        !Number.isFinite(sample.p95LatencyMs) || sample.p95LatencyMs < 0 ||
        !Number.isFinite(sample.errorRate) || sample.errorRate < 0 || sample.errorRate > 1 ||
        !Number.isFinite(sample.throttledRate) || sample.throttledRate < 0 || sample.throttledRate > 1 ||
        !Number.isFinite(sample.cpuUtilizationPercent) || sample.cpuUtilizationPercent < 0 || sample.cpuUtilizationPercent > 100 ||
        !Number.isFinite(sample.memoryUtilizationPercent) || sample.memoryUtilizationPercent < 0 || sample.memoryUtilizationPercent > 100 ||
        !Number.isFinite(sample.eventLoopLagP95Ms) || sample.eventLoopLagP95Ms < 0 ||
        !Number.isFinite(sample.mongoP95LatencyMs) || sample.mongoP95LatencyMs < 0 ||
        !Number.isFinite(sample.redisP95LatencyMs) || sample.redisP95LatencyMs < 0 ||
        (index > 0 && sample.concurrency <= (samples[index - 1]?.concurrency ?? 0))) {
      throw new Error('Traffic Control calibration samples are invalid or not ordered by increasing concurrency.');
    }
  }

  const signalNames: (keyof TrafficControlCapacityThresholds)[] = [
    'maxP95LatencyMs',
    'maxErrorRate',
    'maxThrottledRate',
    'maxCpuUtilizationPercent',
    'maxMemoryUtilizationPercent',
    'maxEventLoopLagP95Ms',
    'maxMongoP95LatencyMs',
    'maxRedisP95LatencyMs',
  ];
  const sampleSignals: Record<keyof TrafficControlCapacityThresholds, (sample: TrafficControlCapacitySample) => boolean> = {
    maxP95LatencyMs: sample => sample.p95LatencyMs > thresholds.maxP95LatencyMs,
    maxErrorRate: sample => sample.errorRate > thresholds.maxErrorRate,
    maxThrottledRate: sample => sample.throttledRate > thresholds.maxThrottledRate,
    maxCpuUtilizationPercent: sample => sample.cpuUtilizationPercent > thresholds.maxCpuUtilizationPercent,
    maxMemoryUtilizationPercent: sample => sample.memoryUtilizationPercent > thresholds.maxMemoryUtilizationPercent,
    maxEventLoopLagP95Ms: sample => sample.eventLoopLagP95Ms > thresholds.maxEventLoopLagP95Ms,
    maxMongoP95LatencyMs: sample => sample.mongoP95LatencyMs > thresholds.maxMongoP95LatencyMs,
    maxRedisP95LatencyMs: sample => sample.redisP95LatencyMs > thresholds.maxRedisP95LatencyMs,
  };

  const kneeIndex = samples.findIndex(sample => signalNames.some(signal => sampleSignals[signal](sample)));
  if (kneeIndex < 0) {
    return Object.freeze({
      status: 'no-saturation-observed',
      sampleCount: samples.length,
      saturationConcurrency: null,
      sustainableThroughputRps: null,
      recommendedThroughputRps: null,
      headroomFactor,
      limitingSignals: Object.freeze([]),
    });
  }

  const knee = samples[kneeIndex];
  if (!knee) {
    throw new Error('Traffic Control calibration could not resolve the detected saturation sample.');
  }
  const sustainable = kneeIndex > 0 ? samples[kneeIndex - 1] : undefined;
  const limitingSignals = signalNames.filter(signal => sampleSignals[signal](knee));
  return Object.freeze({
    status: 'saturation-observed',
    sampleCount: samples.length,
    saturationConcurrency: knee?.concurrency ?? null,
    sustainableThroughputRps: sustainable?.throughputRps ?? null,
    recommendedThroughputRps: sustainable ? Math.floor(sustainable.throughputRps * headroomFactor) : null,
    headroomFactor,
    limitingSignals: Object.freeze(limitingSignals),
  });
}
