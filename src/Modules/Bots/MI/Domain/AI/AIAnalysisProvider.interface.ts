export interface AIAnalysisRequest {
    range: string;
    overview: Record<string, unknown>;
    errors: Record<string, unknown>;
    slowOperations: Record<string, unknown>;
}

export interface AIAnalysisResult {
    summary: string;
    findings: Array<{ severity: 'critical' | 'high' | 'medium' | 'low' | 'info'; title: string; evidence: string; recommendation: string }>;
    limitations: string[];
    provider: string;
}

export interface IAIAnalysisProvider {
    isAvailable(): boolean;
    analyze(input: AIAnalysisRequest): Promise<AIAnalysisResult>;
}

export const AI_ANALYSIS_PROVIDER = Symbol('AI_ANALYSIS_PROVIDER');
