import { useEffect, useState } from 'react';
import { Alert, Box, Button, LinearProgress, Paper, Skeleton, Stack, Typography } from '@mui/material';
import { Add, ArrowOutward, GroupsOutlined, ReceiptLongOutlined, WalletOutlined } from '@mui/icons-material';
import { Link } from 'react-router-dom';
import { dataService } from '../services/data.service';
import { rfmService } from '../services/rfm.service';
import { AnalysisHistoryItem, Segment } from '../types';
import { getApiErrorMessage } from '../utils/apiErrorMessage';
import { segmentColor } from '../utils/segmentColor';

interface Stats {
  totalClients: number;
  totalTransactions: number;
  totalRevenue: number;
}

const number = new Intl.NumberFormat('ru-RU');
const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'BYN' });
const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const panel = { border: '1px solid', borderColor: 'divider', borderRadius: '16px', minWidth: 0 };

export default function DashboardPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [history, setHistory] = useState<AnalysisHistoryItem[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrors([]);
    void Promise.allSettled([
      dataService.getStats(),
      rfmService.getAnalysisHistory({ page: 1, pageSize: 5 }),
      rfmService.getSegments(),
    ]).then(([totals, runs, distribution]) => {
      if (!active) return;
      const issues: string[] = [];
      if (totals.status === 'fulfilled') setStats(totals.value);
      else issues.push(getApiErrorMessage(totals.reason, 'Не удалось загрузить показатели.'));
      if (runs.status === 'fulfilled') setHistory(runs.value.items);
      else issues.push(getApiErrorMessage(runs.reason, 'Не удалось загрузить историю.'));
      if (distribution.status === 'fulfilled') setSegments(distribution.value);
      else issues.push(getApiErrorMessage(distribution.reason, 'Не удалось загрузить сегменты.'));
      setErrors([...new Set(issues)]);
      setLoading(false);
    });
    return () => { active = false; };
  }, [attempt]);

  const metrics = [
    { label: 'Клиенты', value: stats && number.format(stats.totalClients), icon: GroupsOutlined },
    { label: 'Покупки', value: stats && number.format(stats.totalTransactions), icon: ReceiptLongOutlined },
    { label: 'Сумма импортированных операций', value: stats && currency.format(stats.totalRevenue), icon: WalletOutlined },
  ];
  const segmentTotal = segments.reduce((total, item) => total + Number(item.clientCount), 0);
  const largestSegments = [...segments].sort((a, b) => Number(b.clientCount) - Number(a.clientCount)).slice(0, 5);

  return (
    <Stack spacing={3} sx={{ maxWidth: 1450, mx: 'auto' }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} justifyContent="space-between" alignItems={{ xs: 'flex-start', sm: 'center' }}>
        <Box>
          <Typography variant="h4" component="h1" sx={{ fontWeight: 750, letterSpacing: '-0.045em' }}>Обзор клиентской базы</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>Показатели по всем импортированным данным</Typography>
        </Box>
        <Button component={Link} to="/rfm-analysis" variant="contained" disableElevation startIcon={<Add />}>Новый анализ</Button>
      </Stack>

      {errors.length > 0 && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => setAttempt(value => value + 1)}>Повторить</Button>}>{errors.join(' ')}</Alert>}

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 2 }}>
        {metrics.map(({ label, value, icon: Icon }) => (
          <Paper elevation={0} key={label} sx={{ ...panel, p: { xs: 2, lg: 2.5 } }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center">
              <Typography variant="body2" color="text.secondary" fontWeight={600}>{label}</Typography>
              <Box sx={{ width: 36, height: 36, display: 'grid', placeItems: 'center', borderRadius: 2, bgcolor: '#eaf5f3', color: 'primary.main' }}>
                <Icon fontSize="small" />
              </Box>
            </Stack>
            {loading ? <Skeleton width="60%" height={48} /> : (
              <Typography sx={{ mt: 1.5, fontSize: { xs: 28, sm: 26, lg: 32 }, lineHeight: 1.2, fontWeight: 750, letterSpacing: '-0.045em', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{value ?? '—'}</Typography>
            )}
          </Paper>
        ))}
      </Box>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1fr) minmax(0, 0.95fr)' }, gap: 2 }}>
        <Paper elevation={0} sx={{ ...panel, p: { xs: 2, sm: 2.5 } }}>
          <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1} mb={2.5}>
            <Box>
              <Typography variant="h6" component="h2" fontWeight={700}>Распределение клиентов</Typography>
              <Typography variant="body2" color="text.secondary">Крупнейшие сегменты последнего анализа</Typography>
            </Box>
            <Button component={Link} to="/segments" size="small" endIcon={<ArrowOutward fontSize="small" />}>Сегменты</Button>
          </Stack>
          {loading && <Stack spacing={1}>{[0, 1, 2].map(item => <Skeleton key={item} height={42} />)}</Stack>}
          {!loading && largestSegments.length === 0 && <Typography color="text.secondary" variant="body2">Распределение появится после расчёта RFM.</Typography>}
          {!loading && <Stack spacing={2.25}>
            {largestSegments.map(segment => {
              const share = segmentTotal ? (Number(segment.clientCount) / segmentTotal) * 100 : 0;
              return <Box key={segment.rfmPattern}>
                <Stack direction="row" justifyContent="space-between" alignItems="baseline" gap={2} mb={0.75}>
                  <Typography variant="body2" fontWeight={600}>{segment.segmentName}</Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{number.format(segment.clientCount)}</Typography>
                </Stack>
                <LinearProgress variant="determinate" value={share} aria-label={segment.segmentName} sx={{ height: 6, borderRadius: 4, bgcolor: '#edf2f4', '& .MuiLinearProgress-bar': { borderRadius: 4, bgcolor: segmentColor(segment.rfmPattern) } }} />
              </Box>;
            })}
          </Stack>}
        </Paper>

        <Paper elevation={0} sx={{ ...panel, p: { xs: 2, sm: 2.5 } }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} mb={2}>
            <Typography variant="h6" component="h2" fontWeight={700}>Последние запуски</Typography>
            <Button component={Link} to="/analysis-history" size="small" endIcon={<ArrowOutward fontSize="small" />}>Вся история</Button>
          </Stack>
          {loading && <Stack spacing={1}>{[0, 1, 2].map(item => <Skeleton key={item} height={42} />)}</Stack>}
          {!loading && history.length === 0 && <Typography color="text.secondary" variant="body2">Анализы ещё не выполнялись.</Typography>}
          {!loading && <Stack component="ul" sx={{ listStyle: 'none' }}>
            {history.map(run => (
              <Stack component="li" key={run.id} direction="row" alignItems="center" justifyContent="space-between" gap={1.5} sx={{ py: 1.5, borderBottom: '1px solid', borderColor: 'divider', '&:last-child': { borderBottom: 0 } }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" fontWeight={650} sx={{ overflowWrap: 'anywhere' }}>{run.configName}</Typography>
                  <Typography variant="caption" color="text.secondary">{date.format(new Date(run.createdAt))} · {number.format(run.clientsAnalyzed)} кл.</Typography>
                </Box>
                {run.status === 'completed' ? (
                  <Button component={Link} to={'/analyses/' + run.id} size="small" sx={{ flexShrink: 0 }}>Открыть</Button>
                ) : <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>Без оценок</Typography>}
              </Stack>
            ))}
          </Stack>}
        </Paper>
      </Box>
    </Stack>
  );
}
