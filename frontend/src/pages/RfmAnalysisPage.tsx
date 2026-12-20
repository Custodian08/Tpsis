import { FormEvent, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Box, Button, Chip, CircularProgress, Divider, Grid, Paper, Slider, Stack, TextField, Typography } from '@mui/material';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import { rfmService } from '../services/rfm.service';
import { calendarDateLimits, isCalendarDate } from '../utils/calendarDate';
import { transactionRulesDescription } from '../utils/transactionRules';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

const metrics = [
  { code: 'R', name: 'Recency', description: 'Дни с последней учтённой покупки до конца периода.' },
  { code: 'F', name: 'Frequency', description: 'Число покупок за выбранный период.' },
  { code: 'M', name: 'Monetary', description: 'Сумма продаж за вычетом возвратов за выбранный период.' },
];

function validateDate(value: string, input: HTMLInputElement | null, requiredMessage: string) {
  const formatMessage = 'Укажите существующую дату с четырёхзначным годом.';
  if (input?.validity.badInput) return formatMessage;
  if (!value) return requiredMessage;
  return isCalendarDate(value) ? '' : formatMessage;
}

export default function RfmAnalysisPage() {
  const navigate = useNavigate();
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [quartilesCount, setQuartilesCount] = useState(5);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [dateErrors, setDateErrors] = useState({ start: '', end: '' });
  const startInput = useRef<HTMLInputElement>(null);
  const endInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);

  const handleAnalyze = async (event?: FormEvent) => {
    event?.preventDefault();
    if (submitting.current) return;
    const startError = validateDate(startDate, startInput.current, 'Укажите дату начала.');
    let endError = validateDate(endDate, endInput.current, 'Укажите дату окончания.');
    if (!startError && !endError && startDate > endDate) {
      endError = 'Дата окончания не может быть раньше даты начала.';
    }
    setDateErrors({ start: startError, end: endError });
    setError('');
    if (startError || endError) {
      (startError ? startInput : endInput).current?.focus();
      return;
    }

    submitting.current = true;
    setLoading(true);
    try {
      const result = await rfmService.analyze({ startDate, endDate, quartilesCount });
      navigate('/analyses/' + result.analysisConfigId);
    } catch (reason) {
      setError(getApiErrorMessage(reason, 'Не удалось выполнить анализ.'));
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  };

  const setDefaultPeriod = () => {
    const end = new Date();
    const start = new Date();
    start.setMonth(start.getMonth() - 6);
    setEndDate(end.toISOString().split('T')[0]);
    setStartDate(start.toISOString().split('T')[0]);
    setDateErrors({ start: '', end: '' });
    setError('');
  };

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h4" component="h1" gutterBottom>Новый RFM-анализ</Typography>
        <Typography color="text.secondary">Выберите период покупок и число групп для каждой оценки.</Typography>
      </Box>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 2fr) minmax(0, 1fr)' }, gap: 2.5, alignItems: 'start' }}>
        <Paper component="form" noValidate variant="outlined" onSubmit={handleAnalyze} sx={{ overflow: 'hidden' }}>
          <Stack spacing={3} sx={{ p: { xs: 2, sm: 3 } }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'flex-start', sm: 'center' }} justifyContent="space-between">
              <Typography variant="h6" component="h2">Период покупок</Typography>
              <Button type="button" size="small" onClick={setDefaultPeriod} disabled={loading}>Последние 6 месяцев</Button>
            </Stack>
            <Grid container spacing={2}>
              <Grid item xs={12} sm={6}>
                <TextField id="rfm-start-date" fullWidth required label="Дата начала" type="date"
                  inputRef={startInput} inputProps={calendarDateLimits} value={startDate}
                  error={Boolean(dateErrors.start)} helperText={dateErrors.start || undefined} FormHelperTextProps={{ role: 'alert' }}
                  onChange={event => {
                    setStartDate(event.target.value);
                    setDateErrors({ start: '', end: '' });
                    setError('');
                  }}
                  InputLabelProps={{ shrink: true }} disabled={loading} />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField id="rfm-end-date" fullWidth required label="Дата окончания" type="date"
                  inputRef={endInput} inputProps={calendarDateLimits} value={endDate}
                  error={Boolean(dateErrors.end)} helperText={dateErrors.end || undefined} FormHelperTextProps={{ role: 'alert' }}
                  onChange={event => {
                    setEndDate(event.target.value);
                    setDateErrors(current => ({ ...current, end: '' }));
                    setError('');
                  }}
                  InputLabelProps={{ shrink: true }} disabled={loading} />
              </Grid>
            </Grid>
            <Divider />
            <Box>
              <Stack direction="row" spacing={2} alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
                <Typography id="quartiles-label" variant="h6" component="h2">Количество квантилей</Typography>
                <Chip size="small" color="primary" variant="outlined" label={quartilesCount} />
              </Stack>
              <Box sx={{ px: 1 }}>
                <Slider aria-labelledby="quartiles-label" value={quartilesCount} onChange={(_, value) => setQuartilesCount(value as number)} min={3} max={10} step={1} marks={[{ value: 3, label: '3' }, { value: 10, label: '10' }]} valueLabelDisplay="auto" disabled={loading} />
              </Box>
            </Box>
            {error && <Alert severity="error" action={<Button color="inherit" size="small" disabled={loading} onClick={() => void handleAnalyze()}>Повторить</Button>}>{error}</Alert>}
          </Stack>
          <Stack alignItems={{ xs: 'stretch', sm: 'flex-end' }} sx={{ px: { xs: 2, sm: 3 }, py: 2, bgcolor: 'action.hover', borderTop: 1, borderColor: 'divider' }}>
            <Button type="submit" variant="contained" size="large" disabled={loading} endIcon={loading ? <CircularProgress size={16} color="inherit" /> : <ArrowForwardIcon />}>
              {loading ? 'Выполняется анализ…' : 'Выполнить анализ'}
            </Button>
          </Stack>
        </Paper>
        <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
          <Typography variant="h6" component="h2" sx={{ mb: 2 }}>Что учитывает RFM</Typography>
          <Alert severity="info" sx={{ mb: 2 }}>{transactionRulesDescription} Для строк без статуса сохраняются прежние правила учёта.</Alert>
          <Stack spacing={2} divider={<Divider flexItem />}>
            {metrics.map((metric) => (
              <Stack key={metric.code} direction="row" spacing={1.5} alignItems="flex-start">
                <Box sx={{ typography: 'subtitle2', display: 'grid', placeItems: 'center', width: 30, height: 30, flexShrink: 0, borderRadius: 1, bgcolor: 'action.selected', color: 'primary.dark' }}>{metric.code}</Box>
                <Box>
                  <Typography variant="subtitle2">{metric.name}</Typography>
                  <Typography variant="body2" color="text.secondary">{metric.description}</Typography>
                </Box>
              </Stack>
            ))}
          </Stack>
        </Paper>
      </Box>
    </Stack>
  );
}
