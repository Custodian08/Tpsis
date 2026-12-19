import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  FormControl,
  Grid,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  TextField,
  Typography,
} from '@mui/material';
import { Download as DownloadIcon } from '@mui/icons-material';
import AnalysisHistoryPicker from '../components/AnalysisHistoryPicker';
import { useAnalysisResults } from '../hooks/useAnalysisResults';
import { rfmService } from '../services/rfm.service';
import { AnalysisClientFilters, AnalysisHistoryItem } from '../types';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

const emptyFilters = (): AnalysisClientFilters => ({
  search: '', segmentPattern: '', minR: null, maxR: null, minF: null, maxF: null, minM: null, maxM: null,
});
const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'BYN' });

function downloadFile(content: Blob, fileName: string) {
  const url = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ExportPage() {
  const [selectedAnalysis, setSelectedAnalysis] = useState<AnalysisHistoryItem | null>(null);
  const [filters, setFilters] = useState<AnalysisClientFilters>(emptyFilters);
  const [appliedFilters, setAppliedFilters] = useState<AnalysisClientFilters>(emptyFilters);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const exportInProgress = useRef(false);
  const mounted = useRef(true);
  const { data: preview, loading, error: resultError, retry } = useAnalysisResults(selectedAnalysis?.id ?? null, appliedFilters);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const hasUnappliedFilters = JSON.stringify(filters) !== JSON.stringify(appliedFilters);
  const scoreOptions = useMemo(
    () => Array.from({ length: preview?.analysisConfig.quartilesCount || selectedAnalysis?.quartilesCount || 5 }, (_, index) => index + 1),
    [preview?.analysisConfig.quartilesCount, selectedAnalysis?.quartilesCount],
  );

  const updateFilter = (key: keyof AnalysisClientFilters, value: string) => {
    if (exportInProgress.current) return;
    setFilters(current => ({ ...current, [key]: key === 'search' || key === 'segmentPattern' ? value : value === '' ? null : Number(value) }));
  };

  const applyFilters = () => {
    if (exportInProgress.current) return;
    for (const dimension of ['R', 'F', 'M'] as const) {
      const minimum = filters[`min${dimension}`];
      const maximum = filters[`max${dimension}`];
      if (minimum !== null && maximum !== null && minimum > maximum) {
        setError(`Минимальная оценка ${dimension} не может быть больше максимальной.`);
        return;
      }
    }
    setError('');
    setAppliedFilters({ ...filters });
  };

  const resetFilters = useCallback(() => {
    if (exportInProgress.current) return;
    const cleared = emptyFilters();
    setFilters(cleared);
    setAppliedFilters(cleared);
    setError('');
  }, []);

  const selectAnalysis = useCallback((item: AnalysisHistoryItem) => {
    if (exportInProgress.current) return;
    setSelectedAnalysis(item);
    resetFilters();
  }, [resetFilters]);

  const exportResults = async (format: 'csv' | 'json') => {
    if (exportInProgress.current || loading || hasUnappliedFilters || !selectedAnalysis || !preview || preview.totalClients === 0) return;
    const analysis = selectedAnalysis;
    const requestedFilters = { ...appliedFilters };
    exportInProgress.current = true;
    setExporting(true);
    setError('');
    try {
      const { content, fileName } = await rfmService.exportAnalysis(analysis.id, requestedFilters, format);
      if (mounted.current) downloadFile(content, fileName);
    } catch (err: unknown) {
      if (mounted.current) setError(getApiErrorMessage(err, 'Не удалось сформировать экспорт. Повторите попытку.'));
    } finally {
      exportInProgress.current = false;
      if (mounted.current) setExporting(false);
    }
  };

  return (
    <Box>
      <Typography variant="h4" gutterBottom>Экспорт результатов</Typography>
      <Typography variant="body1" color="text.secondary" gutterBottom>
        Выберите запуск и фильтры. CSV и JSON содержат детальные оценки клиентов, параметры анализа и применённые условия.
      </Typography>
      {error && <Alert severity="error" sx={{ mt: 2 }} onClose={() => setError('')}>{error}</Alert>}
      <Paper sx={{ mt: 3, p: 3 }}>
        <Grid container spacing={2}>
          <Grid item xs={12}>
            <AnalysisHistoryPicker labelId="export-analysis-label" selected={selectedAnalysis} onSelect={selectAnalysis} disabled={exporting} />
          </Grid>
          {selectedAnalysis && <>
              <Grid item xs={12} md={6}>
                <TextField fullWidth disabled={exporting} label="Поиск по имени, ID или email" value={filters.search}
                  onChange={event => updateFilter('search', event.target.value)} />
              </Grid>
              <Grid item xs={12} md={6}>
                <FormControl fullWidth disabled={exporting || !preview}>
                  <InputLabel id="export-segment-label">Сегмент</InputLabel>
                  <Select labelId="export-segment-label" label="Сегмент" value={filters.segmentPattern} onChange={event => updateFilter('segmentPattern', event.target.value)}>
                    <MenuItem value="">Все сегменты</MenuItem>
                    {filters.segmentPattern && !preview?.segments.some(segment => segment.rfmPattern === filters.segmentPattern) &&
                      <MenuItem value={filters.segmentPattern}>{filters.segmentPattern}</MenuItem>}
                    {preview?.segments.map(segment => <MenuItem key={segment.rfmPattern} value={segment.rfmPattern}>{segment.segmentName} ({segment.rfmPattern})</MenuItem>)}
                  </Select>
                </FormControl>
              </Grid>
              {(['R', 'F', 'M'] as const).map(dimension => (
                <Grid item xs={12} sm={4} key={dimension}>
                  <Typography variant="caption" color="text.secondary">Оценка {dimension}</Typography>
                  <Box sx={{ display: 'flex', gap: 1 }}>
                    {(['min', 'max'] as const).map(bound => {
                      const key = `${bound}${dimension}` as keyof AnalysisClientFilters;
                      return <FormControl fullWidth key={bound} disabled={exporting}>
                        <InputLabel>{bound === 'min' ? 'От' : 'До'}</InputLabel>
                        <Select label={bound === 'min' ? 'От' : 'До'} value={filters[key] ?? ''} onChange={event => updateFilter(key, String(event.target.value))}>
                          <MenuItem value="">Любая</MenuItem>
                          {scoreOptions.map(value => <MenuItem value={value} key={value}>{value}</MenuItem>)}
                        </Select>
                      </FormControl>;
                    })}
                  </Box>
                </Grid>
              ))}
              <Grid item xs={12}>
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                  <Button variant="contained" onClick={applyFilters} disabled={exporting}>Применить фильтры</Button>
                  <Button onClick={resetFilters} disabled={exporting}>Сбросить</Button>
                </Box>
              </Grid>
          </>}
        </Grid>
      </Paper>

      {resultError && <Alert severity="error" sx={{ mt: 2 }} action={<Button color="inherit" size="small" onClick={retry}>Повторить</Button>}>{resultError}</Alert>}
      {loading ? <Box sx={{ display: 'flex', justifyContent: 'center', p: 3 }}><CircularProgress size={28} /></Box> : preview && (
            <Paper sx={{ mt: 2, p: 3 }}>
              <Typography variant="h6">К экспорту: {preview.totalClients} клиентов · {currency.format(preview.totalMonetary)}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Выгружается полный результат для заданных фильтров, не только текущая страница таблицы.
              </Typography>
              {preview.totalClients === 0 && <Alert severity="info" sx={{ mb: 2 }}>По этим фильтрам нет данных для выгрузки.</Alert>}
              {hasUnappliedFilters && <Alert severity="info" sx={{ mb: 2 }}>Примените изменённые фильтры перед экспортом.</Alert>}
              <Grid container spacing={2}>
                <Grid item xs={12} sm={6}>
                  <Button variant="contained" startIcon={<DownloadIcon />} fullWidth size="large"
                    disabled={exporting || hasUnappliedFilters || preview.totalClients === 0} onClick={() => exportResults('csv')}>
                    {exporting ? 'Формирование…' : 'Скачать CSV для таблиц'}
                  </Button>
                </Grid>
                <Grid item xs={12} sm={6}>
                  <Button variant="outlined" startIcon={<DownloadIcon />} fullWidth size="large"
                    disabled={exporting || hasUnappliedFilters || preview.totalClients === 0} onClick={() => exportResults('json')}>
                    {exporting ? 'Формирование…' : 'Скачать JSON'}
                  </Button>
                </Grid>
              </Grid>
            </Paper>
      )}
    </Box>
  );
}
