import api from './api';
import {
  AnalysisClientDetail,
  AnalysisClientFilters,
  AnalysisConfigSummary,
  AnalysisHistoryPage,
  AnalyzeDto,
  AnalysisInterpretation,
  AnalysisResult,
  FilteredAnalysisResults,
  RfmScore,
  Segment,
} from '../types';

export const rfmService = {
  async analyze(analyzeDto: AnalyzeDto): Promise<AnalysisResult> {
    const response = await api.post<AnalysisResult>('/rfm/analyze', analyzeDto);
    return response.data;
  },

  async getAnalysisHistory(params: {
    page?: number;
    pageSize?: number;
    periodStart?: string;
    periodEnd?: string;
  } = {}): Promise<AnalysisHistoryPage> {
    const response = await api.get<AnalysisHistoryPage>('/rfm/analyses', { params });
    return response.data;
  },

  async getResults(configId: number): Promise<{
    analysisConfig: AnalysisConfigSummary;
    rfmScores: RfmScore[];
    segments: Segment[];
    interpretation: AnalysisInterpretation | null;
  }> {
    const response = await api.get(`/rfm/results/${configId}`);
    return response.data;
  },

  async getAnalysisClients(
    configId: number,
    filters: AnalysisClientFilters,
    page = 1,
    pageSize = 25,
  ): Promise<FilteredAnalysisResults> {
    const queryParams: Record<string, string | number> = { page, pageSize };
    for (const [key, value] of Object.entries(filters)) {
      if (value !== null && value !== undefined && value !== '') {
        queryParams[key] = value;
      }
    }
    const response = await api.get<FilteredAnalysisResults>(`/rfm/results/${configId}/clients`, {
      params: queryParams,
    });
    return response.data;
  },

  async exportAnalysis(id: number, filters: AnalysisClientFilters, format: 'csv' | 'json') {
    const params = {
      ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== null && value !== '')),
      format,
    };
    const response = await api.get<Blob>(`/rfm/results/${id}/export`, { params, responseType: 'blob' });
    const disposition = response.headers['content-disposition'];
    const suggestedName = typeof disposition === 'string'
      ? /filename="?([a-zA-Z0-9._-]+)"?(?:;|$)/i.exec(disposition)?.[1]
      : undefined;
    return { content: response.data, fileName: suggestedName || `rfm_analysis_${id}.${format}` };
  },

  async getAnalysisClient(configId: number, clientId: number): Promise<AnalysisClientDetail> {
    const response = await api.get<AnalysisClientDetail>(
      `/rfm/results/${configId}/clients/${clientId}`,
    );
    return response.data;
  },

  async getSegments(): Promise<Segment[]> {
    const response = await api.get<Segment[]>('/rfm/segments');
    return response.data;
  },
};
