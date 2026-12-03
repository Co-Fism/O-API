export type IntelligenceCategory =
    | 'slow' | 'database' | 'databaseError' | 'token' | 'security'
    | 'serverError' | 'clientError' | 'throttle' | 'business'
    | 'background' | 'external' | 'incident';

export interface IntelligenceLogRecord {
    time?: string;
    category?: string;
    event?: string;
    message?: string;
    [key: string]: unknown;
}

export interface IntelligenceQuery {
    categories: IntelligenceCategory[];
    from: Date;
    to: Date;
    limit: number;
}
