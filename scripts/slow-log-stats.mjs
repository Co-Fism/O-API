import { readFile } from 'node:fs/promises';

const statsPath = new URL('../logs/slow-operations-stats.json', import.meta.url);

try {
    const stats = JSON.parse(await readFile(statsPath, 'utf8'));
    const totals = stats.totals ?? {};

    console.log('\nSlow MongoDB operations');
    console.log('Updated:', stats.updatedAt ?? 'unknown');
    console.table([{
        operations: totals.count ?? 0,
        averageMs: totals.averageDurationMs ?? 0,
        minimumMs: totals.minDurationMs ?? 0,
        maximumMs: totals.maxDurationMs ?? 0,
        groups: totals.operationGroups ?? 0,
    }]);

    const ranked = Object.entries(stats.slowestByMaxDuration ?? {}).slice(0, 10)
        .map(([operation, item]) => ({
            operation,
            count: item.count,
            averageMs: item.averageDurationMs,
            minimumMs: item.minDurationMs,
            maximumMs: item.maxDurationMs,
            totalMs: item.totalDurationMs,
        }));

    console.log('\nTop 10 by maximum single-operation duration');
    console.table(ranked);

    const cumulative = Object.entries(stats.slowestByTotalDuration ?? {}).slice(0, 10)
        .map(([operation, item]) => ({
            operation,
            count: item.count,
            averageMs: item.averageDurationMs,
            totalMs: item.totalDurationMs,
            maximumMs: item.maxDurationMs,
        }));

    console.log('\nTop 10 by cumulative duration');
    console.table(cumulative);
} catch (error) {
    console.error('Unable to read slow-operation statistics. Run the API and generate at least one slow-operation event first.');
    process.exitCode = 1;
}
