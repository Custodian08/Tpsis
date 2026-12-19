import { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, FormControl, InputLabel, MenuItem, Select, Typography } from '@mui/material';
import { rfmService } from '../services/rfm.service';
import { AnalysisHistoryItem, AnalysisHistoryPage } from '../types';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

const HISTORY_PAGE_SIZE = 100;
// The existing history contract caps both page size and page number.
const MAX_HISTORY_PAGE = 100;

interface AnalysisHistoryPickerProps {
  labelId: string;
  label?: string;
  selectNewest?: boolean;
  selected: AnalysisHistoryItem | null;
  onSelect: (item: AnalysisHistoryItem) => void;
  disabled?: boolean;
}

/**
 * Keep the selected run while browsing history. Each request loads at most one
 * page; incomplete runs do not prevent reaching completed runs on older pages.
 */
export default function AnalysisHistoryPicker({ labelId, label = 'Запуск анализа', selectNewest = true, selected, onSelect, disabled = false }: AnalysisHistoryPickerProps) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState<{ page: number; revision: number; data: AnalysisHistoryPage } | null>(null);
  const [failure, setFailure] = useState<{ page: number; revision: number; message: string } | null>(null);
  const current = response?.page === page && response.revision === revision ? response.data : null;
  const error = failure?.page === page && failure.revision === revision ? failure.message : '';
  const loading = !current && !error;
  const completed = current?.items.filter(item => item.status === 'completed') || [];

  useEffect(() => {
    let active = true;
    rfmService.getAnalysisHistory({ page, pageSize: HISTORY_PAGE_SIZE })
      .then(data => {
        if (active) setResponse({ page, revision, data });
      })
      .catch(err => {
        if (active) setFailure({ page, revision, message: getApiErrorMessage(err, 'Не удалось загрузить сохранённые анализы.') });
      });
    return () => { active = false; };
  }, [page, revision]);

  // Default to the newest completed run on the first successful page visited.
  useEffect(() => {
    if (selectNewest && !selected && current) {
      const first = current.items.find(item => item.status === 'completed');
      if (first) onSelect(first);
    }
  }, [current, selected, onSelect, selectNewest]);

  const options = selected && !completed.some(item => item.id === selected.id) ? [selected, ...completed] : completed;
  const totalPages = Math.max(1, current?.totalPages ?? response?.data.totalPages ?? 1);
  const accessiblePages = Math.min(totalPages, MAX_HISTORY_PAGE);
  const changePage = (next: number) => {
    setPage(next);
    setRevision(value => value + 1);
  };

  return (
    <Box>
      <FormControl fullWidth disabled={disabled || loading || Boolean(error) || options.length === 0}>
        <InputLabel id={labelId}>{label}</InputLabel>
        <Select labelId={labelId} label={label} value={selected ? String(selected.id) : ''}
          onChange={event => {
            const item = options.find(option => String(option.id) === event.target.value);
            if (item) onSelect(item);
          }}>
          {options.map(item => (
            <MenuItem value={String(item.id)} key={item.id}>
              {new Date(item.createdAt).toLocaleString('ru-RU')} · {item.periodStart || 'старый запуск'} — {item.periodEnd || '—'} · {item.clientsAnalyzed} клиентов · {item.snapshotStatus === 'complete' ? 'снимок' : 'только оценки'}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      {totalPages > 1 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 1 }}>
          <Button size="small" disabled={disabled || loading || page <= 1} onClick={() => changePage(page - 1)}>Новые</Button>
          <Typography variant="caption" color="text.secondary">Страница истории {page} из {accessiblePages}</Typography>
          <Button size="small" disabled={disabled || loading || page >= accessiblePages} onClick={() => changePage(page + 1)}>Старые</Button>
        </Box>
      )}
      {totalPages > accessiblePages && <Alert severity="info" sx={{ mt: 1 }}>API позволяет просмотреть первые {MAX_HISTORY_PAGE * HISTORY_PAGE_SIZE} запусков.</Alert>}
      {loading && <Box sx={{ display: 'flex', justifyContent: 'center', p: 2 }}><CircularProgress size={24} /></Box>}
      {error && <Alert severity="error" sx={{ mt: 1 }} action={<Button color="inherit" size="small" disabled={disabled} onClick={() => setRevision(value => value + 1)}>Повторить</Button>}>{error}</Alert>}
      {current && completed.length === 0 && (
        <Alert severity="info" sx={{ mt: 1 }}>
          {current.total === 0 ? 'Пока нет сохранённых анализов. Сначала выполните RFM-анализ.' : 'На этой странице истории нет завершённых запусков.'}
        </Alert>
      )}
    </Box>
  );
}
