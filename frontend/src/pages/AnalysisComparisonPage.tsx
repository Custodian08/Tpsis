import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, Chip, CircularProgress, Grid, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TablePagination, TableRow, Typography } from '@mui/material';
import AnalysisHistoryPicker from '../components/AnalysisHistoryPicker';
import api from '../services/api';
import { AnalysisConfigSummary, AnalysisHistoryItem } from '../types';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

type RunSummary = Pick<AnalysisConfigSummary, 'id' | 'configName' | 'quartilesCount' | 'snapshotStatus' | 'transactionRulesVersion'>;
type ComparisonQuery = { fromId: number; toId: number };
type Transition = {
  fromPattern: string | null;
  toPattern: string | null;
  fromName: string | null;
  toName: string | null;
  count: number;
};
type Comparison = { from: RunSummary; to: RunSummary; quartilesDiffer: boolean; transactionRulesDiffer: boolean; transitions: Transition[] };
type ClientPage = {
  items: Array<{ clientId: number; clientExternalId: string | null; fullName: string | null }>;
  total: number;
  page: number;
  pageSize: number;
};
type Response<T> = { data: T } | { error: string };
const PAGE_SIZE = 25;

function transitionType(transition: Transition, comparable: boolean) {
  if (transition.fromPattern === null) return { text: 'Появились', color: 'success' } as const;
  if (transition.toPattern === null) return { text: 'Выбыли', color: 'warning' } as const;
  if (!comparable) return { text: 'Оба анализа', color: 'default' } as const;
  return transition.fromPattern === transition.toPattern
    ? { text: 'Без изменений', color: 'default' } as const
    : { text: 'Смена сегмента', color: 'primary' } as const;
}

function segmentLabel(pattern: string | null, name: string | null) {
  if (pattern === null) return '—';
  return name && !name.includes(pattern) ? `${name} (${pattern})` : name || pattern;
}

export default function AnalysisComparisonPage() {
  const [from, setFrom] = useState<AnalysisHistoryItem | null>(null);
  const [to, setTo] = useState<AnalysisHistoryItem | null>(null);
  const [query, setQuery] = useState<ComparisonQuery | null>(null);
  const [response, setResponse] = useState<Response<Comparison> | null>(null);
  const [transitionPage, setTransitionPage] = useState(0);
  const [transition, setTransition] = useState<Transition | null>(null);
  const [page, setPage] = useState(0);
  const [details, setDetails] = useState<Response<ClientPage> | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    api.get<Comparison>('/rfm/compare', { params: query, signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setResponse({ data });
    }).catch(error => {
      if (!controller.signal.aborted) setResponse({ error: getApiErrorMessage(error, 'Не удалось сравнить анализы.') });
    });
    return () => controller.abort();
  }, [query]);

  useEffect(() => {
    if (!query || !transition) return;
    const controller = new AbortController();
    const params = {
      ...query,
      fromPattern: transition.fromPattern ?? undefined,
      toPattern: transition.toPattern ?? undefined,
      page: page + 1,
      pageSize: PAGE_SIZE,
    };
    api.get<ClientPage>('/rfm/compare/clients', { params, signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setDetails({ data });
    }).catch(error => {
      if (!controller.signal.aborted) setDetails({ error: getApiErrorMessage(error, 'Не удалось загрузить список клиентов.') });
    });
    return () => controller.abort();
  }, [page, query, transition, detailRetry]);

  const resetResults = () => {
    setQuery(null);
    setResponse(null);
    setTransition(null);
    setTransitionPage(0);
    setDetails(null);
    setPage(0);
  };

  const compare = () => {
    if (!from || !to || from.id === to.id) return;
    resetResults();
    setQuery({ fromId: from.id, toId: to.id });
  };

  const result = response && 'data' in response ? response.data : null;
  const clients = details && 'data' in details ? details.data : null;
  const sameAnalysis = from !== null && from.id === to?.id;

  return (
    <Box>
      <Button component={Link} to="/analysis-history" sx={{ mb: 1 }}>К истории анализов</Button>
      <Typography variant="h4" component="h1" gutterBottom>Сравнение анализов</Typography>
      <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, my: 2 }}>
        <Grid container spacing={2}>
          <Grid item xs={12} md={6}>
            <AnalysisHistoryPicker labelId="comparison-from" label="Исходный анализ" selected={from} selectNewest={false}
              onSelect={item => { setFrom(item); resetResults(); }} />
          </Grid>
          <Grid item xs={12} md={6}>
            <AnalysisHistoryPicker labelId="comparison-to" label="Целевой анализ" selected={to} selectNewest={false}
              onSelect={item => { setTo(item); resetResults(); }} />
          </Grid>
        </Grid>
        {sameAnalysis && <Alert severity="warning" sx={{ mt: 2 }}>Выберите два разных запуска.</Alert>}
        <Button variant="contained" sx={{ mt: 2 }} onClick={compare} disabled={!from || !to || sameAnalysis || Boolean(query && !response)}>
          Сравнить
        </Button>
      </Paper>
      {query && !response && <CircularProgress size={26} aria-label="Сравнение анализов" />}
      {response && 'error' in response && <Alert severity="error">{response.error}</Alert>}
      {result && (
        <Stack spacing={2}>
          {result.quartilesDiffer && (
            <Alert severity="warning">Число квантилей различается ({result.from.quartilesCount} и {result.to.quartilesCount}). Одинаковые коды могут соответствовать разным порогам. Сегменты между запусками напрямую не сопоставимы.</Alert>
          )}
          {result.transactionRulesDiffer && (
            <Alert severity="warning">Правила учёта транзакций различаются ({result.from.transactionRulesVersion} и {result.to.transactionRulesVersion}). Переходы могут быть связаны с изменением правил расчёта.</Alert>
          )}
          {(result.from.snapshotStatus === 'legacy' || result.to.snapshotStatus === 'legacy') && (
            <Alert severity="info">В старых запусках профили клиентов не сохранены. Для клиентов, чей профиль недоступен, указан внутренний ID.</Alert>
          )}
          <Paper variant="outlined">
            <Typography variant="h6" component="h2" sx={{ p: 2 }}>Переходы между сегментами</Typography>
            <TableContainer>
              <Table size="small" aria-label="Переходы между сегментами" sx={{ minWidth: 560 }}>
                <TableHead><TableRow>
                  <TableCell>Исходный сегмент</TableCell><TableCell>Целевой сегмент</TableCell>
                  <TableCell>Тип перехода</TableCell><TableCell align="right">Клиенты</TableCell><TableCell align="right">Список</TableCell>
                </TableRow></TableHead>
                <TableBody>{result.transitions.slice(transitionPage * PAGE_SIZE, (transitionPage + 1) * PAGE_SIZE).map(item => {
                  const type = transitionType(item, !result.quartilesDiffer && !result.transactionRulesDiffer);
                  return (
                    <TableRow hover key={`${item.fromPattern ?? ''}-${item.toPattern ?? ''}`} selected={transition === item}>
                      <TableCell>{segmentLabel(item.fromPattern, item.fromName)}</TableCell>
                      <TableCell>{segmentLabel(item.toPattern, item.toName)}</TableCell>
                      <TableCell><Chip size="small" label={type.text} color={type.color} variant="outlined" /></TableCell>
                      <TableCell align="right">{item.count.toLocaleString('ru-RU')}</TableCell>
                      <TableCell align="right"><Button size="small" aria-expanded={transition === item}
                        aria-controls={transition === item ? 'comparison-clients' : undefined}
                        onClick={() => {
                          setTransition(transition === item ? null : item);
                          setDetails(null);
                          setPage(0);
                        }}>Клиенты</Button></TableCell>
                    </TableRow>
                  );
                })}</TableBody>
              </Table>
            </TableContainer>
            {result.transitions.length > PAGE_SIZE && (
              <TablePagination component="div" count={result.transitions.length} page={transitionPage} rowsPerPage={PAGE_SIZE}
                rowsPerPageOptions={[PAGE_SIZE]} getItemAriaLabel={type => type === 'next' ? 'Следующая страница переходов' : 'Предыдущая страница переходов'}
                labelDisplayedRows={({ from, to, count }) => `${from}–${to} из ${count}`}
                onPageChange={(_, value) => {
                  setTransitionPage(value);
                  setTransition(null);
                  setDetails(null);
                  setPage(0);
                }} />
            )}
            {!result.transitions.length && <Alert severity="info" sx={{ m: 2 }}>В выбранных анализах нет переходов.</Alert>}
          </Paper>
          {transition && (
            <Paper id="comparison-clients" variant="outlined">
              <Typography variant="h6" component="h2" sx={{ p: 2 }}>
                Клиенты · {segmentLabel(transition.fromPattern, transition.fromName)} → {segmentLabel(transition.toPattern, transition.toName)}
              </Typography>
              {!details && <CircularProgress size={24} aria-label="Загрузка клиентов" sx={{ m: 2 }} />}
              {details && 'error' in details && (
                <Alert severity="error" sx={{ m: 2 }} action={<Button onClick={() => {
                  setDetails(null);
                  setDetailRetry(value => value + 1);
                }}>Повторить</Button>}>{details.error}</Alert>
              )}
              {clients && (
                <>
                  <Table size="small" aria-label="Клиенты выбранного перехода">
                    <TableHead><TableRow><TableCell>Клиент</TableCell><TableCell>ID в исходных данных</TableCell></TableRow></TableHead>
                    <TableBody>
                      {clients.items.map(client => (
                        <TableRow hover key={client.clientId}>
                          <TableCell>{client.fullName || `Клиент №${client.clientId}`}</TableCell>
                          <TableCell>{client.clientExternalId || '—'}</TableCell>
                        </TableRow>
                      ))}
                      {!clients.items.length && <TableRow><TableCell colSpan={2}>Клиенты не найдены.</TableCell></TableRow>}
                    </TableBody>
                  </Table>
                  <TablePagination component="div" count={clients.total} page={page} rowsPerPage={PAGE_SIZE}
                    rowsPerPageOptions={[PAGE_SIZE]} getItemAriaLabel={type => type === 'next' ? 'Следующая страница' : 'Предыдущая страница'}
                    labelDisplayedRows={({ from, to, count }) => `${from}–${to} из ${count}`}
                    onPageChange={(_, value) => { setDetails(null); setPage(value); }} />
                </>
              )}
            </Paper>
          )}
        </Stack>
      )}
    </Box>
  );
}
