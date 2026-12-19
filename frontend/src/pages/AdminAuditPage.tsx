import { FormEvent, Fragment, useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, IconButton, LinearProgress, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import api from '../services/api';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

interface AuditEvent {
  id: string;
  occurredAt: string;
  requestId: string | null;
  eventType: string;
  outcome: string;
  actorUserId: number | null;
  subjectKind: string | null;
  subjectId: string | null;
  reasonCode: string | null;
}

interface AuditPage {
  items: AuditEvent[];
  nextCursor: string | null;
}

const emptyFilters = { from: '', to: '', eventType: '', outcome: '', actorId: '', requestId: '' };
const outcomes: Record<string, string> = {
  success: 'Успех',
  rejected: 'Отклонено',
  failure: 'Ошибка',
  unavailable: 'Недоступно',
};

const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'medium', timeStyle: 'long', timeZone: 'UTC',
});

export default function AdminAuditPage() {
  const [filters, setFilters] = useState(emptyFilters);
  const [query, setQuery] = useState<Record<string, string>>({});
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [page, setPage] = useState<AuditPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filterError, setFilterError] = useState('');
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const cursor = cursors[cursors.length - 1];

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setPage(null);
    setOpenEventId(null);
    api.get<AuditPage>('/users/admin/audit-events', {
      params: { ...query, cursor: cursor ?? undefined, pageSize: 50 },
      signal: controller.signal,
    }).then(response => {
      if (!controller.signal.aborted) setPage(response.data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(getApiErrorMessage(err, 'Не удалось загрузить журнал действий.'));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [cursor, query, revision]);

  const applyFilters = (event: FormEvent) => {
    event.preventDefault();
    if (filters.from && filters.to && filters.from > filters.to) {
      setFilterError('Начало периода не может быть позже окончания.');
      return;
    }
    const clean = Object.fromEntries(Object.entries(filters).map(([field, value]) => [field, value.trim()]).filter(([, value]) => value));
    for (const field of ['from', 'to']) {
      if (clean[field]) clean[field] = new Date(clean[field]).toISOString();
    }
    setFilterError('');
    setCursors([null]);
    setQuery(clean);
  };

  const update = (key: keyof typeof filters, value: string) => setFilters(current => ({ ...current, [key]: value }));

  return (
    <Box>
      <Typography variant="h4" component="h1" gutterBottom>Журнал действий</Typography>
      <Paper component="form" variant="outlined" onSubmit={applyFilters} sx={{ p: 2, mb: 2 }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>

          <TextField size="small" type="datetime-local" label="От (местное время)" InputLabelProps={{ shrink: true }}
            value={filters.from} onChange={event => update('from', event.target.value)} />
          <TextField size="small" type="datetime-local" label="До (местное время)" InputLabelProps={{ shrink: true }}
            value={filters.to} onChange={event => update('to', event.target.value)} />
          <TextField size="small" label="Код события" value={filters.eventType}
            onChange={event => update('eventType', event.target.value.toUpperCase())} />
          <TextField select size="small" label="Результат" value={filters.outcome} sx={{ minWidth: 140 }}
            onChange={event => update('outcome', event.target.value)}>
            <MenuItem value="">Все результаты</MenuItem>
            {Object.entries(outcomes).map(([value, name]) => <MenuItem key={value} value={value}>{name}</MenuItem>)}
          </TextField>
          <TextField size="small" type="number" label="ID пользователя" inputProps={{ min: 1, step: 1 }}
            value={filters.actorId} onChange={event => update('actorId', event.target.value)} />
          <TextField size="small" label="ID запроса" value={filters.requestId}
            onChange={event => update('requestId', event.target.value)} />
        </Box>
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mt: 2 }}>
          <Button type="submit" variant="contained">Применить фильтры</Button>
          <Button onClick={() => {
            setFilters(emptyFilters);
            setFilterError('');
            setCursors([null]);
            setQuery({});
          }}>Сбросить</Button>
        </Stack>
      </Paper>
      {filterError && <Alert severity="warning" sx={{ mb: 2 }}>{filterError}</Alert>}
      {error && <Alert severity="error" action={<Button onClick={() => setRevision(value => value + 1)}>Повторить</Button>}>{error}</Alert>}
      {loading && <LinearProgress aria-label="Загрузка журнала" />}
      {page && !page.items.length && <Alert severity="info">Событий по заданным фильтрам нет.</Alert>}
      {page && page.items.length > 0 && (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small" aria-label="События журнала действий" sx={{ minWidth: 560 }}>
            <TableHead><TableRow>
              <TableCell>Время (UTC)</TableCell>
              <TableCell>Событие</TableCell>
              <TableCell>Результат</TableCell>
              <TableCell>Пользователь</TableCell>
              <TableCell align="right">Детали</TableCell>
            </TableRow></TableHead>
            <TableBody>{page.items.map(item => {
              const open = openEventId === item.id;
              const detailsId = `audit-event-${item.id}`;
              return (
                <Fragment key={item.id}>
                  <TableRow hover>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{dateFormat.format(new Date(item.occurredAt))}</TableCell>
                    <TableCell sx={{ fontFamily: 'monospace' }}>{item.eventType}</TableCell>
                    <TableCell><Chip size="small" variant="outlined" label={outcomes[item.outcome] || item.outcome}
                      color={item.outcome === 'success' ? 'success' : item.outcome === 'failure' ? 'error' : 'warning'} /></TableCell>
                    <TableCell>{item.actorUserId ?? '—'}</TableCell>
                    <TableCell align="right">
                      <IconButton size="small" aria-label={open ? 'Скрыть детали события' : 'Показать детали события'}
                        aria-expanded={open} aria-controls={open ? detailsId : undefined}
                        onClick={() => setOpenEventId(open ? null : item.id)}>
                        <ExpandMoreIcon sx={{ transform: open ? 'rotate(180deg)' : 'none' }} />
                      </IconButton>
                    </TableCell>
                  </TableRow>
                  {open && (
                    <TableRow id={detailsId}>
                      <TableCell colSpan={5} sx={{ bgcolor: 'action.hover' }}>
                        <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', columnGap: 2, rowGap: 0.5, my: 1, '& dd': { m: 0, overflowWrap: 'anywhere' }, '& dt': { color: 'text.secondary' } }}>
                          <dt>ID события</dt><dd>{item.id}</dd>
                          <dt>Объект</dt><dd>{[item.subjectKind, item.subjectId].filter(Boolean).join(' · ') || '—'}</dd>
                          <dt>Причина</dt><dd>{item.reasonCode ?? '—'}</dd>
                          <dt>ID запроса</dt><dd>{item.requestId ?? '—'}</dd>
                        </Box>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}</TableBody>
          </Table>
        </TableContainer>
      )}
      <Stack direction="row" spacing={2} sx={{ mt: 2, alignItems: 'center' }}>
        <Button disabled={loading || cursors.length < 2} onClick={() => setCursors(value => value.slice(0, -1))}>Назад</Button>
        <Typography variant="body2">Страница {cursors.length}</Typography>
        <Button disabled={loading || !page?.nextCursor} onClick={() => {
          if (page?.nextCursor) setCursors([...cursors, page.nextCursor]);
        }}>Далее</Button>
      </Stack>
    </Box>
  );
}
