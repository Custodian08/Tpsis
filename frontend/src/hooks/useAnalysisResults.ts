import { useEffect, useState } from 'react';
import { rfmService } from '../services/rfm.service';
import { AnalysisClientFilters, FilteredAnalysisResults } from '../types';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

type RequestState = {
  id: number;
  filters: AnalysisClientFilters;
  revision: number;
} & (
  { status: 'success'; data: FilteredAnalysisResults } |
  { status: 'error'; message: string }
);

// Keep a response tied to the exact run, immutable filter object and retry.
// The previous response becomes invalid immediately, before the next effect runs.
export function useAnalysisResults(id: number | null, filters: AnalysisClientFilters) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<RequestState | null>(null);
  const current = state?.id === id && state.filters === filters && state.revision === revision ? state : null;

  useEffect(() => {
    setState(null);
    if (id === null) return;
    let active = true;
    rfmService.getAnalysisClients(id, filters, 1, 25)
      .then(data => {
        if (data.analysisConfig.id !== id) throw new Error('Получены данные другого анализа.');
        if (active) setState({ id, filters, revision, status: 'success', data });
      })
      .catch(err => {
        if (active) setState({ id, filters, revision, status: 'error', message: getApiErrorMessage(err, 'Не удалось загрузить результат анализа.') });
      });
    return () => { active = false; };
  }, [id, filters, revision]);

  return {
    data: current?.status === 'success' ? current.data : null,
    error: current?.status === 'error' ? current.message : '',
    loading: id !== null && !current,
    retry: () => setRevision(value => value + 1),
  };
}
