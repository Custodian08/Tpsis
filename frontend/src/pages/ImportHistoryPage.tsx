import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, Chip, CircularProgress, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TablePagination, TableRow, Typography } from '@mui/material';
import api from '../services/api';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

interface ImportHistoryItem {
  id: number | string;
  createdAt: string;
  format: 'csv' | 'xls' | 'xlsx';
  status: 'success' | 'rejected' | 'failure';
  rowsInFile: number | null;
  transactionsImported: number;
  duplicateRows: number;
  conflictRows: number;
}

interface ImportHistory {
  items: ImportHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const statuses = {
  success: { label: 'Завершён', color: 'success' },
  rejected: { label: 'Отклонён', color: 'warning' },
  failure: { label: 'Ошибка', color: 'error' },
} as const;
const PAGE_SIZE = 10;
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });

export default function ImportHistoryPage() {
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<ImportHistory | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api.get<ImportHistory>('/data/import/history', {
      params: { page: page + 1, pageSize: PAGE_SIZE },
      signal: controller.signal,
    }).then(response => {
      if (!controller.signal.aborted) setData(response.data);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(getApiErrorMessage(reason, 'Не удалось загрузить историю импорта.'));
    });
    return () => controller.abort();
  }, [page, revision]);

  const loading = !data && !error;
  return (
    <Stack spacing={2}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography variant="h4" component="h1">История импорта</Typography>
        <Button component={Link} to="/import" variant="outlined">К импорту данных</Button>
      </Box>
      {loading && <CircularProgress size={26} aria-label="Загрузка истории импорта" />}
      {error && <Alert severity="error" action={<Button onClick={() => {
        setError('');
        setRevision(value => value + 1);
      }}>Повторить</Button>}>{error}</Alert>}
      {data && !data.items.length && <Alert severity="info">История импорта пока пуста.</Alert>}
      {data && data.items.length > 0 && (
        <Paper variant="outlined">
          <TableContainer>
            <Table size="small" aria-label="История импорта" sx={{ minWidth: 690 }}>
              <TableHead><TableRow>
                <TableCell>ID импорта</TableCell><TableCell>Дата и время</TableCell><TableCell>Формат</TableCell><TableCell>Статус</TableCell>
                <TableCell align="right">Строки</TableCell><TableCell align="right">Импортировано</TableCell>
                <TableCell align="right">Дубликаты</TableCell><TableCell align="right">Конфликты</TableCell>
              </TableRow></TableHead>
              <TableBody>{data.items.map(item => (
                <TableRow hover key={item.id}>
                  <TableCell>{item.id}</TableCell>
                  <TableCell>{dateFormat.format(new Date(item.createdAt))}</TableCell>
                  <TableCell>{item.format.toUpperCase()}</TableCell>
                  <TableCell><Chip size="small" variant="outlined" {...statuses[item.status]} /></TableCell>
                  <TableCell align="right">{item.rowsInFile ?? '—'}</TableCell>
                  <TableCell align="right">{item.transactionsImported}</TableCell>
                  <TableCell align="right">{item.duplicateRows}</TableCell>
                  <TableCell align="right">{item.conflictRows}</TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
          </TableContainer>
          <TablePagination component="div" count={data.total} page={page} rowsPerPage={PAGE_SIZE} rowsPerPageOptions={[PAGE_SIZE]}
            onPageChange={(_, value) => { setData(null); setPage(value); }}
            getItemAriaLabel={type => type === 'next' ? 'Следующая страница' : 'Предыдущая страница'}
            labelDisplayedRows={({ from, to, count }) => `${from}–${to} из ${count}`} />
        </Paper>
      )}
    </Stack>
  );
}
