import { IntelligenceLogRecord, IntelligenceQuery } from '../Entities/IntelligenceLog.entity.js';

export const INTELLIGENCE_LOG_REPOSITORY = 'IIntelligenceLogRepository';

export interface IIntelligenceLogRepository {
    find(query: IntelligenceQuery): Promise<IntelligenceLogRecord[]>;
}
