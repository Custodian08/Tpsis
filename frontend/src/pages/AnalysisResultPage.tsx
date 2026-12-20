import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Chip,
  IconButton,
  Stack,
  Tab,
  Tabs,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControl,
  Grid,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Tooltip as MuiTooltip,
  Typography,
} from '@mui/material';
import { ArrowBack as BackIcon, Close as CloseIcon } from '@mui/icons-material';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AnalysisClientDetail, AnalysisClientFilters, AnalysisInterpretation, FilteredAnalysisResults } from '../types';
import { rfmService } from '../services/rfm.service';
import { clientSearchError, MAX_CLIENT_SEARCH_LENGTH, validateClientFilters } from '../utils/clientFilters';
import { getApiErrorMessage } from '../utils/apiErrorMessage';
import { transactionRulesDescription, transactionStatusLabels } from '../utils/transactionRules';
import { segmentColor } from '../utils/segmentColor';

const initialFilters = (): AnalysisClientFilters => ({
  search: '',
  segmentPattern: '',
  minR: null,
  maxR: null,
  minF: null,
  maxF: null,
  minM: null,
  maxM: null,
});

const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'BYN' });

export default function AnalysisResultPage() {
  const { configId: configIdParam } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const configId = /^[1-9]\d{0,9}$/.test(configIdParam ?? '') && Number(configIdParam) <= 2147483647
    ? Number(configIdParam)
    : NaN;
  const [data, setData] = useState<FilteredAnalysisResults | null>(null);
  const [interpretation, setInterpretation] = useState<AnalysisInterpretation | null>(null);
  const [filters, setFilters] = useState<AnalysisClientFilters>(() => filtersFromSearch(searchParams));
  const [appliedFilters, setAppliedFilters] = useState<AnalysisClientFilters>(() => filtersFromSearch(searchParams));
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [filterError, setFilterError] = useState('');
  const invalidSearch = Array.from(filters.search).length > MAX_CLIENT_SEARCH_LENGTH;
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState(searchParams.has('segmentPattern') ? 'clients' : 'overview');
  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  const [clientDetail, setClientDetail] = useState<AnalysisClientDetail | null>(null);
  const [clientLoading, setClientLoading] = useState(false);
  const [clientError, setClientError] = useState('');
  const [clientRetry, setClientRetry] = useState(0);

  useEffect(() => {
    let active = true;
    if (!Number.isInteger(configId) || configId <= 0) return () => { active = false; };
    rfmService.getResults(configId)
      .then(result => { if (active) setInterpretation(result.interpretation); })
      .catch(() => { if (active) setInterpretation(null); });
    return () => { active = false; };
  }, [configId]);
  useEffect(() => {
    let active = true;
    if (!Number.isInteger(configId) || configId <= 0) {
      setError('Некорректный номер анализа');
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    setError('');
    rfmService.getAnalysisClients(configId, appliedFilters, page + 1, 25)
      .then(result => { if (active) setData(result); })
      .catch(err => {
        if (active) setError(getApiErrorMessage(err, 'Не удалось загрузить результат анализа.'));
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [configId, appliedFilters, page]);

  useEffect(() => {
    let active = true;
    if (selectedClientId === null) {
      setClientDetail(null);
      return () => { active = false; };
    }
    setClientLoading(true);
    setClientError('');
    rfmService.getAnalysisClient(configId, selectedClientId)
      .then(detail => { if (active) setClientDetail(detail); })
      .catch(err => {
        if (active) setClientError(getApiErrorMessage(err, 'Не удалось загрузить карточку клиента.'));
      })
      .finally(() => { if (active) setClientLoading(false); });
    return () => { active = false; };
  }, [configId, selectedClientId, clientRetry]);

  const levels = useMemo(
    () => Array.from({ length: data?.analysisConfig.quartilesCount || 5 }, (_, index) => index + 1),
    [data?.analysisConfig.quartilesCount],
  );

  const setScoreFilter = (field: keyof AnalysisClientFilters, value: string) => {
    setFilterError('');
    setFilters(current => ({ ...current, [field]: value === '' ? null : Number(value) }));
  };

  const applyFilters = () => {
    const message = validateClientFilters(filters);
    setFilterError(message);
    if (message) return;
    setPage(0);
    setAppliedFilters({ ...filters });
  };

  const resetFilters = () => {
    setFilterError('');
    const cleared = initialFilters();
    setFilters(cleared);
    setAppliedFilters(cleared);
    setPage(0);
  };

  const chooseSegment = (pattern: string) => {
    const next = { ...appliedFilters, segmentPattern: pattern };
    setFilters(next);
    setAppliedFilters(next);
    setPage(0);
    setActiveTab('clients');
  };

  const filterSelect = (label: string, minField: keyof AnalysisClientFilters, maxField: keyof AnalysisClientFilters) => (
    <Grid item xs={12} sm={4}>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Box sx={{ display: 'flex', gap: 1 }}>
        <FormControl fullWidth size="small">
          <InputLabel>От</InputLabel>
          <Select
            label="От"
            value={filters[minField] ?? ''}
            onChange={event => setScoreFilter(minField, String(event.target.value))}
          >
            <MenuItem value="">Любая</MenuItem>
            {levels.map(value => <MenuItem value={value} key={value}>{value}</MenuItem>)}
          </Select>
        </FormControl>
        <FormControl fullWidth size="small">
          <InputLabel>До</InputLabel>
          <Select
            label="До"
            value={filters[maxField] ?? ''}
            onChange={event => setScoreFilter(maxField, String(event.target.value))}
          >
            <MenuItem value="">Любая</MenuItem>
            {levels.map(value => <MenuItem value={value} key={value}>{value}</MenuItem>)}
          </Select>
        </FormControl>
      </Box>
    </Grid>
  );

  return (
    <Box>
      <Button startIcon={<BackIcon />} onClick={() => navigate('/analysis-history')} sx={{ mb: 1 }}>
        К истории анализов
      </Button>

      {error && <Alert severity="error" sx={{ mb: 2 }} action={Number.isFinite(configId) ? (
        <Button color="inherit" size="small" onClick={resetFilters}>Сбросить фильтры и повторить</Button>
      ) : undefined}>{error}</Alert>}
      {filterError && filterError !== clientSearchError && <Alert severity="warning" sx={{ mb: 2 }}>{filterError}</Alert>}
      {loading && !data ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 6 }}><CircularProgress /></Box>
      ) : data ? (
        <>
          <Paper variant="outlined" sx={{ position: 'sticky', top: { xs: 56, sm: 64 }, zIndex: 2, mb: 3, overflow: 'hidden' }}>
            <Box sx={{ px: { xs: 2, sm: 3 }, py: 2.5 }}>
              <Typography component="h1" variant="h4">{data.analysisConfig.configName}</Typography>
              <Stack direction="row" alignItems="center" useFlexGap flexWrap="wrap" spacing={1.5} sx={{ mt: 1.5 }}>
                <Chip size="small" variant="outlined" label={`Период: ${data.analysisConfig.periodStart || '—'} — ${data.analysisConfig.periodEnd || '—'}`} />
                <Chip size="small" variant="outlined" label={`Квантилей: ${data.analysisConfig.quartilesCount}`} />
                <MuiTooltip title={data.analysisConfig.snapshotStatus === 'complete'
                  ? 'Профили, покупки и оценки зафиксированы на момент расчёта. Последующий импорт не изменит этот результат.'
                  : 'Для старого запуска доступны оценки. Исходные профили и покупки не были сохранены.'}>
                  <Chip tabIndex={0} size="small" color={data.analysisConfig.snapshotStatus === 'complete' ? 'success' : 'warning'}
                    label={data.analysisConfig.snapshotStatus === 'complete' ? 'Исторический снимок сохранён' : 'Без исторического снимка'} />
                </MuiTooltip>
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                Дата отсчёта Recency: {data.analysisConfig.referenceDate || '—'} · метод: {data.analysisConfig.scoringMethodVersion} · правила транзакций: {data.analysisConfig.transactionRulesVersion || 'legacy-signed-v1'}
              </Typography>
            </Box>
            <Tabs value={activeTab} onChange={(_, value: string) => setActiveTab(value)}
              variant="scrollable" aria-label="Разделы результатов анализа" sx={{ px: { xs: 0.5, sm: 2 }, borderTop: 1, borderColor: 'divider' }}>
              <Tab id="analysis-tab-overview" aria-controls="analysis-panel-overview" value="overview" label="Обзор" />
              <Tab id="analysis-tab-clients" aria-controls="analysis-panel-clients" value="clients" label="Клиенты" />
              <Tab id="analysis-tab-segments" aria-controls="analysis-panel-segments" value="segments" label="Сегменты" />
            </Tabs>
          </Paper>

          {data.analysisConfig.snapshotStatus !== 'complete' && <Alert severity="warning" sx={{ mb: 2 }}>
            Доступны сохранённые оценки. Исходные профили и покупки для этого запуска не сохранены.
          </Alert>}
          {activeTab === 'overview' && <Box role="tabpanel" id="analysis-panel-overview" aria-labelledby="analysis-tab-overview">
            <Alert severity="info" sx={{ mb: 2 }}>
              {data.analysisConfig.transactionRulesVersion === 'transaction-status-v1'
                ? transactionRulesDescription + ' Для строк без статуса сохраняются прежние правила учёта.'
                : 'Сохранённые оценки рассчитаны по прежним правилам учёта транзакций.'}
            </Alert>
            <Grid container spacing={2} sx={{ mb: 2 }}>
              <Grid item xs={12} md={4}>
                <Card><CardContent>
                  <Typography color="text.secondary" variant="body2">Клиентов по фильтру</Typography>
                  <Typography variant="h5">{data.totalClients}</Typography>
                </CardContent></Card>
              </Grid>
              <Grid item xs={12} md={4}>
                <Card><CardContent>
                  <Typography color="text.secondary" variant="body2">Сумма Monetary по фильтру</Typography>
                  <Typography variant="h5">{currency.format(data.totalMonetary)}</Typography>
                </CardContent></Card>
              </Grid>
              <Grid item xs={12} md={4}>
                <Card><CardContent>
                  <Typography color="text.secondary" variant="body2">Сегментов в выборке</Typography>
                  <Typography variant="h5">{data.segments.length}</Typography>
                </CardContent></Card>
              </Grid>
            </Grid>

            {interpretation && (
              <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, mb: 3 }}>
                <Typography variant="h6" component="h2" gutterBottom>Интеллектуальная интерпретация</Typography>
                {interpretation.status === 'available'
                  ? <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>{interpretation.summary}</Typography>
                  : <Alert severity="warning" sx={{ mb: 2 }}>{interpretation.summary}</Alert>}
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 3fr) minmax(0, 2fr)' }, gap: 2 }}>
                  {interpretation.insights.length > 0 && <Box component="section" aria-labelledby="insights-title">
                    <Typography id="insights-title" variant="subtitle1" component="h3" sx={{ mb: 1 }}>Что видно по данным</Typography>
                    <Stack component="ul" spacing={1} sx={{ listStyle: 'none', m: 0, p: 0 }}>
                      {interpretation.insights.map((insight, index) => {
                        const dash = insight.indexOf(' — ');
                        return <Box component="li" key={index} sx={{ border: 1, borderColor: 'divider', borderRadius: '10px', px: 1.5, py: 1.25 }}>
                          <Typography variant="body2">
                            {dash > 0 ? <><strong>{insight.slice(0, dash)}</strong>{insight.slice(dash)}</> : insight}
                          </Typography>
                        </Box>;
                      })}
                    </Stack>
                  </Box>}
                  {interpretation.recommendations.length > 0 && <Box component="section" aria-labelledby="recommendations-title" sx={{ bgcolor: 'action.hover', borderRadius: '12px', p: 1.5 }}>
                    <Typography id="recommendations-title" variant="subtitle1" component="h3" sx={{ mb: 1 }}>Что проверить дальше</Typography>
                    <Stack component="ol" spacing={1.5} sx={{ m: 0, pl: 3, '& li::marker': { color: 'primary.main', fontWeight: 700 } }}>
                      {interpretation.recommendations.map((item, index) => <Typography component="li" variant="body2" key={index}>{item}</Typography>)}
                    </Stack>
                  </Box>}
                </Box>
              </Paper>
            )}
          </Box>}
          {activeTab === 'segments' && <Box role="tabpanel" id="analysis-panel-segments" aria-labelledby="analysis-tab-segments">
            {data.segments.length > 0 && (
              <Grid container spacing={2} sx={{ mb: 3 }}>
                <Grid item xs={12} lg={6}>
                  <Paper sx={{ p: 2, height: 360 }}>
                    <Typography variant="h6" gutterBottom>Доля клиентов по сегментам</Typography>
                    <ResponsiveContainer width="100%" height="90%">
                      <BarChart data={data.segments} margin={{ bottom: 50, left: 4, right: 12 }}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="segmentName" angle={-30} textAnchor="end" interval={0} height={75} />
                        <YAxis />
                        <Tooltip formatter={(value: number) => `${value}%`} />
                        <Bar dataKey="clientShare" name="Клиенты" cursor="pointer" radius={[4, 4, 0, 0]}
                          onClick={entry => chooseSegment(entry.rfmPattern)}>
                          {data.segments.map(segment => <Cell key={segment.rfmPattern} fill={segmentColor(segment.rfmPattern)} />)}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </Paper>
                </Grid>
                <Grid item xs={12} lg={6}>
                  <Paper sx={{ p: 2, height: 360 }}>
                    <Typography variant="h6" gutterBottom>Денежный вклад по сегментам</Typography>
                    <ResponsiveContainer width="100%" height="90%">
                      <BarChart data={data.segments} margin={{ bottom: 50, left: 4, right: 12 }}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="segmentName" angle={-30} textAnchor="end" interval={0} height={75} />
                        <YAxis />
                        <Tooltip formatter={(value: number) => currency.format(value)} />
                        <Legend />
                        <Bar dataKey="monetaryTotal" name="Monetary" cursor="pointer" radius={[4, 4, 0, 0]}
                          onClick={entry => chooseSegment(entry.rfmPattern)}>
                          {data.segments.map(segment => <Cell key={segment.rfmPattern} fill={segmentColor(segment.rfmPattern)} />)}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </Paper>
                </Grid>
              </Grid>
            )}

            <Paper variant="outlined" sx={{ p: 2.5 }}>
              <Typography variant="h6" gutterBottom>Сегменты анализа</Typography>
              {data.segments.length === 0 && <Typography color="text.secondary">Нет сегментов по выбранным фильтрам.</Typography>}
              <Stack gap={1} alignItems="flex-start">
                {data.segments.map(segment => (
                  <Button key={segment.rfmPattern} onClick={() => chooseSegment(segment.rfmPattern)}
                    startIcon={<Box component="span" sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: segmentColor(segment.rfmPattern) }} />}>
                    {segment.segmentName} ({segment.rfmPattern}) · {segment.clientCount}
                  </Button>
                ))}
              </Stack>
            </Paper>
          </Box>}
          {activeTab === 'clients' && <Box role="tabpanel" id="analysis-panel-clients" aria-labelledby="analysis-tab-clients">
            <Paper sx={{ p: 2, mb: 3 }}>
              <Typography variant="h6" gutterBottom>Фильтры клиентов</Typography>
              <Grid container spacing={2}>
                <Grid item xs={12} md={6}>
                  <TextField
                    fullWidth
                    size="small"
                    label="Поиск по имени, ID или email"
                    id="analysis-client-search"
                    value={filters.search}
                    error={invalidSearch}
                    helperText={invalidSearch ? clientSearchError : undefined}
                    FormHelperTextProps={{ role: 'alert' }}
                    onChange={event => setFilters(current => ({ ...current, search: event.target.value }))}
                    onKeyDown={event => { if (event.key === 'Enter') applyFilters(); }}
                  />
                </Grid>
                <Grid item xs={12} md={6}>
                  <FormControl fullWidth size="small">
                    <InputLabel>Сегмент</InputLabel>
                    <Select
                      label="Сегмент"
                      value={filters.segmentPattern}
                      onChange={event => setFilters(current => ({ ...current, segmentPattern: event.target.value }))}
                    >
                      <MenuItem value="">Все сегменты</MenuItem>
                      {data.segments.map(segment => (
                        <MenuItem key={segment.rfmPattern} value={segment.rfmPattern}>
                          {segment.segmentName} ({segment.rfmPattern})
                        </MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                </Grid>
                {filterSelect('Recency', 'minR', 'maxR')}
                {filterSelect('Frequency', 'minF', 'maxF')}
                {filterSelect('Monetary', 'minM', 'maxM')}
                <Grid item xs={12}>
                  <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    <Button variant="contained" onClick={applyFilters}>Применить фильтры</Button>
                    <Button variant="text" onClick={resetFilters}>Сбросить</Button>
                  </Box>
                </Grid>
              </Grid>
            </Paper>

            <Paper>
              <Box sx={{ p: 2, pb: 0 }}>
                <Typography variant="h6">Клиенты анализа</Typography>
                <Typography variant="body2" color="text.secondary">
                  Нажмите на строку, чтобы увидеть профиль и покупки в периоде.
                </Typography>
              </Box>
              {loading ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', p: 3 }}><CircularProgress size={28} /></Box>
              ) : data.scores.length ? (
                <>
                  <TableContainer>
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Клиент</TableCell>
                          <TableCell>Сегмент</TableCell>
                          <TableCell align="right">R</TableCell>
                          <TableCell align="right">F</TableCell>
                          <TableCell align="right">M</TableCell>
                          <TableCell align="right">Давность, дн.</TableCell>
                          <TableCell align="right">Транзакции</TableCell>
                          <TableCell align="right">Monetary</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {data.scores.map(score => (
                          <TableRow
                            key={score.id}
                            hover
                            onClick={() => setSelectedClientId(score.clientId)}
                            sx={{ cursor: 'pointer' }}
                          >
                            <TableCell>
                              <Button
                                variant="text"
                                size="small"
                                aria-haspopup="dialog"
                                onClick={event => {
                                  event.stopPropagation();
                                  setSelectedClientId(score.clientId);
                                }}
                                sx={{ minWidth: 0, textAlign: 'left', textTransform: 'none' }}
                              >
                                {score.fullName || score.clientExternalId || `Клиент №${score.clientId}`}
                              </Button>
                              {score.fullName && <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>{score.clientExternalId}</Typography>}
                            </TableCell>
                            <TableCell><Chip size="small" variant="outlined" label={score.rfmSegment}
                              icon={<Box component="span" sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: segmentColor(score.rfmSegment) }} />} /></TableCell>
                            <TableCell align="right">{score.rScore}</TableCell>
                            <TableCell align="right">{score.fScore}</TableCell>
                            <TableCell align="right">{score.mScore}</TableCell>
                            <TableCell align="right">{score.recencyDays}</TableCell>
                            <TableCell align="right">{score.frequencyCount}</TableCell>
                            <TableCell align="right">{currency.format(score.monetaryValue)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableContainer>
                  <TablePagination
                    component="div"
                    count={data.totalClients}
                    page={page}
                    rowsPerPage={25}
                    rowsPerPageOptions={[25]}
                    onPageChange={(_, nextPage) => setPage(nextPage)}
                  />
                </>
              ) : (
                <Alert severity="info" sx={{ m: 2 }}>
                  {appliedFilters.search || appliedFilters.segmentPattern || appliedFilters.minR !== null ||
                  appliedFilters.maxR !== null || appliedFilters.minF !== null || appliedFilters.maxF !== null ||
                  appliedFilters.minM !== null || appliedFilters.maxM !== null
                    ? 'По заданным фильтрам клиенты не найдены. Измените условия или сбросьте фильтры.'
                    : 'В этом запуске нет сохранённых результатов клиентов.'}
                </Alert>
              )}
            </Paper>
          </Box>}
        </>
      ) : null}

      <Dialog open={selectedClientId !== null} onClose={() => setSelectedClientId(null)} maxWidth={false} aria-labelledby="client-panel-title"
        sx={{ '& .MuiDialog-container': { justifyContent: 'flex-end' } }}
        PaperProps={{ sx: { m: 0, borderRadius: 0, width: { xs: '100%', sm: 560 }, height: '100%', maxHeight: '100%', maxWidth: '100%' } }}>
        <DialogTitle id="client-panel-title" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          Карточка клиента
          <IconButton aria-label="Закрыть карточку" onClick={() => setSelectedClientId(null)}><CloseIcon /></IconButton>
        </DialogTitle>
        <DialogContent>
          {clientLoading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}><CircularProgress /></Box>
          ) : clientError ? (
            <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => setClientRetry(value => value + 1)}>Повторить</Button>}>{clientError}</Alert>
          ) : clientDetail ? (
            <>
              {clientDetail.client && clientDetail.clientSource !== 'unavailable' && (
                <>
                  <Typography variant="h6">{clientDetail.client.fullName || clientDetail.client.clientExternalId}</Typography>
                  <Typography variant="body2" color="text.secondary" gutterBottom>
                    ID: {clientDetail.client.clientExternalId} · {clientDetail.client.email || 'email не указан'} ·{' '}
                    {clientDetail.client.phone || 'телефон не указан'}
                  </Typography>
                </>
              )}
              <Grid container spacing={1} sx={{ my: 1 }}>
                <Grid item xs={6} md={3}><Typography variant="body2">Сегмент: {clientDetail.rfm.segmentName}</Typography></Grid>
                <Grid item xs={6} md={3}><Typography variant="body2">R/F/M: {clientDetail.rfm.rScore}/{clientDetail.rfm.fScore}/{clientDetail.rfm.mScore}</Typography></Grid>
                <Grid item xs={6} md={3}><Typography variant="body2">Транзакций: {clientDetail.rfm.frequencyCount}</Typography></Grid>
                <Grid item xs={6} md={3}><Typography variant="body2">Monetary: {currency.format(clientDetail.rfm.monetaryValue)}</Typography></Grid>
              </Grid>
              <Typography variant="subtitle1" sx={{ mt: 2 }}>Транзакции в расчёте</Typography>
              {clientDetail.transactionSource === 'unavailable' ? (
                <Alert severity="info" sx={{ mt: 1 }}>Исходный набор транзакций не сохранён.</Alert>
              ) : clientDetail.transactions.length ? (
                <>
                  {clientDetail.transactionsTruncated && (
                    <Alert severity="info" sx={{ my: 1 }}>
                      Показаны последние 100 из {clientDetail.transactionsTotal} транзакций.
                    </Alert>
                  )}
                  <TableContainer component={Paper} variant="outlined" sx={{ mt: 1 }}>
                    <Table size="small" sx={{ minWidth: 540 }}>
                      <TableHead><TableRow>
                        <TableCell>Дата</TableCell><TableCell align="right">Сумма</TableCell>
                        <TableCell align="right">Товаров</TableCell><TableCell>Оплата</TableCell>
                        <TableCell>Операция</TableCell><TableCell>ID импорта</TableCell>
                      </TableRow></TableHead>
                      <TableBody>{clientDetail.transactions.map(transaction => (
                        <TableRow key={transaction.id}>
                          <TableCell>{transaction.transactionDate}</TableCell>
                          <TableCell align="right">{currency.format(transaction.amount)}</TableCell>
                          <TableCell align="right">{transaction.itemsCount}</TableCell>
                          <TableCell>{transaction.paymentMethod || '—'}</TableCell>
                          <TableCell>{transaction.transactionStatus ? transactionStatusLabels[transaction.transactionStatus] : 'Не указан'}</TableCell>
                          <TableCell>{transaction.importBatchId ?? '—'}</TableCell>
                        </TableRow>
                      ))}</TableBody>
                    </Table>
                  </TableContainer>
                </>
              ) : (
                <Alert severity="info" sx={{ mt: 1 }}>Покупки за сохранённый период не найдены.</Alert>
              )}
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </Box>
  );
}

function filtersFromSearch(params: URLSearchParams): AnalysisClientFilters {
  const filters = initialFilters();
  const pattern = params.get('segmentPattern');
  filters.segmentPattern = pattern && /^\d{3,6}$/.test(pattern) ? pattern : '';
  for (const key of ['minR', 'maxR', 'minF', 'maxF', 'minM', 'maxM'] as const) {
    const value = params.get(key);
    if (value !== null && /^(?:[1-9]|10)$/.test(value)) filters[key] = Number(value);
  }
  return filters;
}
