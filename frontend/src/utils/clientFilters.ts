import { AnalysisClientFilters } from '../types';

export const MAX_CLIENT_SEARCH_LENGTH = 100;
export const clientSearchError = 'Введите не более 100 символов для поиска.';

export function validateClientFilters(filters: AnalysisClientFilters) {
  if (Array.from(filters.search).length > MAX_CLIENT_SEARCH_LENGTH) return clientSearchError;
  for (const dimension of ['R', 'F', 'M'] as const) {
    const minimum = filters[`min${dimension}`];
    const maximum = filters[`max${dimension}`];
    if (minimum !== null && maximum !== null && minimum > maximum) {
      return `Минимальная оценка ${dimension} не может быть больше максимальной.`;
    }
  }
  return '';
}
