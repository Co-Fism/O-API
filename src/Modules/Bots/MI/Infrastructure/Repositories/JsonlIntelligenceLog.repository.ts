import { Injectable } from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { IntelligenceCategory, IntelligenceLogRecord, IntelligenceQuery } from '../../Domain/Entities/IntelligenceLog.entity.js';
import { IIntelligenceLogRepository } from '../../Domain/Repositories/IntelligenceLog.repository.interface.js';

const FILES: Record<IntelligenceCategory, string> = {
    slow: 'slow-operations.jsonl', database: 'database-changes.jsonl',
    databaseError: 'database-errors.jsonl', token: 'token-events.jsonl',
    security: 'security-events.jsonl', serverError: 'server-errors.jsonl',
    clientError: 'client-errors.jsonl', throttle: 'throttle-spam.jsonl',
    business: 'business-events.jsonl', background: 'background-jobs.jsonl',
    external: 'external-services.jsonl', incident: 'infrastructure-incidents.jsonl',
};

@Injectable()
export class JsonlIntelligenceLogRepository implements IIntelligenceLogRepository {
    private readonly directory = path.resolve(process.cwd(), process.env.STRUCTURED_LOG_DIRECTORY ?? 'logs');

    async find(query: IntelligenceQuery): Promise<IntelligenceLogRecord[]> {
        const result: IntelligenceLogRecord[] = [];
        const maxPerFile = Math.max(1, Math.min(20_000, query.limit));
        for (const category of query.categories) {
            const file = FILES[category];
            if (!file) continue;
            for (const suffix of ['', '.1', '.2', '.3']) {
                const filePath = path.join(this.directory, file + suffix);
                try { await access(filePath); } catch { continue; }
                const stream = createReadStream(filePath, { encoding: 'utf8' });
                const lines = createInterface({ input: stream, crlfDelay: Infinity });
                const tail: string[] = [];
                try {
                    for await (const line of lines) {
                        if (!line.trim()) continue;
                        tail.push(line);
                        if (tail.length > maxPerFile * 2) tail.splice(0, maxPerFile);
                    }
                    for (const line of tail) {
                        try {
                            const record = JSON.parse(line) as IntelligenceLogRecord;
                            const timestamp = typeof record.time === 'string' ? Date.parse(record.time) : NaN;
                            if (!Number.isFinite(timestamp) || timestamp < query.from.getTime() || timestamp > query.to.getTime()) continue;
                            result.push(record);
                        } catch { /* Ignore malformed individual log lines; never fail the whole analysis. */ }
                    }
                } finally { stream.destroy(); }
            }
        }
        return result.sort((a, b) => Date.parse(String(a.time ?? '')) - Date.parse(String(b.time ?? ''))).slice(-query.limit);
    }
}
