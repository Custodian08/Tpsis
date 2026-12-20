import { Link } from 'react-router-dom';
import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  Typography,
  Paper,
  Button,
  Alert,
  CircularProgress,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Chip,
  Stack,
  Step,
  StepLabel,
  Stepper,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import { Upload as UploadIcon } from '@mui/icons-material';
import { dataService } from '../services/data.service';
import { ImportPreview, ImportResult } from '../types';
import { transactionStatusLabels } from '../utils/transactionRules';
import { getApiErrorMessage } from '../utils/apiErrorMessage';

const rowStatusLabels = {
  new: 'Новая',
  duplicate: 'Дубликат',
  conflict: 'Конфликт',
} as const;

const MAX_IMPORT_SIZE_BYTES = 10 * 1024 * 1024;
type ImportFormat = 'csv' | 'excel';
type VerifiedPreview = { file: File; format: ImportFormat; data: ImportPreview };

function getFileFormat(file: File): ImportFormat | null {
  if (/\.csv$/i.test(file.name)) return 'csv';
  if (/\.(xlsx|xls)$/i.test(file.name)) return 'excel';
  return null;
}

function getImportErrorMessage(error: unknown, fallback: string) {
  const response = (error as { response?: { status?: number; data?: { errors?: string[] } } } | null)?.response;
  const data = response?.data;
  const message = getApiErrorMessage(error, fallback);
  const rowErrors = Array.isArray(data?.errors) ? data.errors.join('\n') : '';
  return { message: rowErrors ? `${message}\n${rowErrors}` : message, conflict: response?.status === 409 };
}

export default function ImportPage() {
  const [sampleStatus, setSampleStatus] = useState<keyof typeof rowStatusLabels | 'all'>('all');
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [verifiedPreview, setVerifiedPreview] = useState<VerifiedPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const selectedFileRef = useRef<File | null>(null);
  const previewRef = useRef<VerifiedPreview | null>(null);
  const busyRef = useRef(false);
  const completedRef = useRef(false);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const preview = verifiedPreview?.file === file ? verifiedPreview.data : null;
  const format = file && getFileFormat(file);
  const formatLabel = format === 'excel' ? 'Excel' : 'CSV';
  const displayRows = preview?.sampleRows.filter(row => sampleStatus === 'all' || row.status === sampleStatus) ?? [];
  const step = result ? 3 : preview || confirming ? 2 : file ? 1 : 0;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const setCheckedPreview = (value: VerifiedPreview | null) => {
    previewRef.current = value;
    if (value) setSampleStatus('all');
    setVerifiedPreview(value);
  };

  const replaceSelection = (selectedFile: File | null, message = '') => {
    generationRef.current += 1;
    selectedFileRef.current = selectedFile;
    completedRef.current = false;
    setFile(selectedFile);
    setCheckedPreview(null);
    setResult(null);
    setError(message);
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (busyRef.current) return;
    const selectedFile = event.currentTarget.files?.[0] || null;
    if (!selectedFile) {
      replaceSelection(null);
      return;
    }

    let message = '';
    if (selectedFile.size > MAX_IMPORT_SIZE_BYTES) {
      message = 'Размер файла не должен превышать 10 МБ.';
    } else if (selectedFile.size === 0) {
      message = 'Файл не содержит данных.';
    } else if (!getFileFormat(selectedFile)) {
      message = 'Выберите файл CSV или Excel.';
    }
    if (message) {
      event.currentTarget.value = '';
      replaceSelection(null, message);
      return;
    }
    replaceSelection(selectedFile);
  };

  const runOperation = async (format: ImportFormat, confirm: boolean) => {
    // Refs lock the operation synchronously, including rapid successive events
    // before React renders the disabled buttons.
    const capturedFile = selectedFileRef.current;
    if (!mountedRef.current || busyRef.current || completedRef.current ||
      !capturedFile || getFileFormat(capturedFile) !== format) return;

    const checked = previewRef.current;
    if (confirm && (checked?.file !== capturedFile || checked.format !== format || checked.data.conflictRows > 0)) return;

    busyRef.current = true;
    const generation = ++generationRef.current;
    const isCurrent = () => mountedRef.current && generationRef.current === generation &&
      selectedFileRef.current === capturedFile;

    setLoading(true);
    setConfirming(confirm);
    setError('');
    setCheckedPreview(null);
    try {
      if (confirm) {
        const data = await (format === 'csv'
          ? dataService.importCSV(capturedFile)
          : dataService.importExcel(capturedFile));
        if (isCurrent()) {
          completedRef.current = true;
          setResult(data);
        }
      } else {
        const data = await (format === 'csv'
          ? dataService.previewCSV(capturedFile)
          : dataService.previewExcel(capturedFile));
        if (isCurrent()) setCheckedPreview({ file: capturedFile, format, data });
      }
    } catch (err: unknown) {
      if (isCurrent()) {
        const label = format === 'csv' ? 'CSV' : 'Excel';
        const { message, conflict } = getImportErrorMessage(err, confirm ? `Ошибка при импорте ${label}` : `Не удалось проверить ${label}`);
        // A missing success response does not prove that the server did not
        // commit the import. Recheck the file instead of blindly submitting it.
        if (confirm && conflict) {
          setError(`${message}\nФайл не импортирован. Проверьте его повторно, чтобы увидеть актуальные конфликты.`);
        } else {
          setError(confirm ? `${message}\nПеред повторным импортом заново проверьте файл.` : message);
        }
      }
    } finally {
      if (isCurrent()) {
        busyRef.current = false;
        setLoading(false);
        setConfirming(false);
      }
    }
  };

  const retryPreview = () => {
    const currentFile = selectedFileRef.current;
    const format = currentFile && getFileFormat(currentFile);
    if (format) void runOperation(format, false);
  };

  const clearSelection = () => {
    if (busyRef.current) return;
    if (inputRef.current) inputRef.current.value = '';
    replaceSelection(null);
  };

  return (
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }} justifyContent="space-between">
        <Typography variant="h4" component="h1">Импорт данных</Typography>
        <Button component={Link} to="/import/history" variant="outlined">История импорта</Button>
      </Stack>
      <Paper variant="outlined" sx={{ mt: 2, p: { xs: 2, sm: 3 } }}>
        <Stepper activeStep={step} alternativeLabel sx={{ mb: 3 }}>
          {['Файл', 'Предпросмотр', 'Подтверждение'].map(label => (
            <Step key={label}><StepLabel>{label}</StepLabel></Step>
          ))}
        </Stepper>

        <Box sx={{ border: '1px dashed', borderColor: 'divider', borderRadius: 2, p: { xs: 2, sm: 3 } }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }}>
            <Box sx={{ display: 'grid', placeItems: 'center', flexShrink: 0, width: 44, height: 44, borderRadius: 1.5, color: 'primary.main', bgcolor: 'action.selected' }}>
              <UploadIcon aria-hidden />
            </Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography fontWeight={650} sx={{ overflowWrap: 'anywhere' }}>{file?.name ?? 'CSV или Excel'}</Typography>
              <Typography variant="body2" color="text.secondary">
                {file ? `${(file.size / 1024).toFixed(2)} КБ` : 'Форматы CSV, XLSX, XLS · до 10 МБ'}
              </Typography>
            </Box>
            <Button component="label" variant="outlined" disabled={loading}
              sx={{ position: 'relative', '&:focus-within': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 3 } }}>
              {file ? 'Выбрать другой файл' : 'Выбрать файл'}
              <input
                type="file"
                accept=".csv,.xlsx,.xls"
                aria-label="Выберите файл CSV или Excel"
                ref={inputRef}
                onChange={handleFileChange}
                disabled={loading}
                style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
              />
            </Button>
            {file && <Button disabled={loading} onClick={clearSelection}>Убрать</Button>}
          </Stack>
        </Box>

        {loading && (
          <Stack direction="row" spacing={2} alignItems="center" sx={{ mt: 2 }} role="status">
            <CircularProgress size={18} />
            <Typography variant="body2">{confirming ? 'Импорт данных…' : 'Проверка файла…'}</Typography>
          </Stack>
        )}
        {error && (
          <Alert severity="error" sx={{ mt: 2 }} action={file ? <Button color="inherit" size="small" disabled={loading} onClick={retryPreview}>Повторить проверку</Button> : undefined}>
            <span style={{ whiteSpace: 'pre-line' }}>{error}</span>
          </Alert>
        )}

        {preview && (
          <Box sx={{ mt: 3 }}>
            <Typography variant="h6" component="h2">Предпросмотр</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Клиенты: {preview.clientsInFile} · транзакции: {preview.transactionsInFile} · {preview.dateFrom} — {preview.dateTo}
            </Typography>
            {preview.conflictRows > 0 && (
              <Alert severity="error" sx={{ mb: 2 }}
                action={<Button color="inherit" size="small" onClick={() => setSampleStatus('conflict')}>Показать конфликты</Button>}>
                Импорт заблокирован: один и тот же ID указан для покупок с разными данными. Уберите конфликтную строку или исправьте её ID, если это другая покупка. Затем выберите исправленный файл и проверьте его снова.
              </Alert>
            )}
            <ToggleButtonGroup exclusive size="small" value={sampleStatus} aria-label="Фильтр строк предпросмотра"
              onChange={(_, value: typeof sampleStatus | null) => { if (value) setSampleStatus(value); }}
              sx={{ display: 'flex', flexWrap: 'wrap', mb: 2 }}>
              <ToggleButton value="all">Все · {preview.transactionsInFile}</ToggleButton>
              <ToggleButton value="new">Новые · {preview.newRows}</ToggleButton>
              <ToggleButton value="duplicate">Дубликаты · {preview.duplicateRows}</ToggleButton>
              <ToggleButton value="conflict">Конфликты · {preview.conflictRows}</ToggleButton>
            </ToggleButtonGroup>
            <TableContainer component={Paper} variant="outlined">
              <Table size="small" aria-label="Пример данных перед импортом" sx={{ minWidth: 760 }}>
                <TableHead><TableRow>
                  <TableCell>ID транзакции</TableCell><TableCell>Статус строки</TableCell><TableCell>Операция</TableCell><TableCell>ID клиента</TableCell>
                  <TableCell>Имя</TableCell><TableCell>Дата</TableCell>
                  <TableCell align="right">Сумма, BYN</TableCell><TableCell align="right">Товары</TableCell>
                </TableRow></TableHead>
                <TableBody>
                  {displayRows.map((row, index) => (
                    <TableRow hover key={`${row.clientExternalId}-${row.transactionDate}-${index}`}>
                      <TableCell>{row.transactionId ?? '—'}</TableCell>
                      <TableCell><Chip size="small" variant="outlined" label={rowStatusLabels[row.status]}
                        color={row.status === 'conflict' ? 'error' : row.status === 'new' ? 'success' : 'default'} /></TableCell>
                      <TableCell>{row.transactionStatus ? transactionStatusLabels[row.transactionStatus] : 'Не указан'}</TableCell>
                      <TableCell>{row.clientExternalId}</TableCell>
                      <TableCell>{row.fullName || '—'}</TableCell>
                      <TableCell>{row.transactionDate}</TableCell>
                      <TableCell align="right">{row.amount.toFixed(2)}</TableCell>
                      <TableCell align="right">{row.itemsCount}</TableCell>
                    </TableRow>
                  ))}
                  {!displayRows.length && <TableRow><TableCell colSpan={8}>В образце нет строк с таким статусом.</TableCell></TableRow>}
                </TableBody>
              </Table>
            </TableContainer>
            {preview.transactionsInFile > preview.sampleRows.length && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                Фильтр применяется к образцу из {preview.sampleRows.length} строк. Счётчики относятся ко всему файлу.
              </Typography>
            )}
          </Box>
        )}

        {!result && (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 2 }}>
            <Button variant="contained" disabled={!format || loading || Boolean(preview?.conflictRows)}
              aria-busy={loading} onClick={() => { if (format) void runOperation(format, Boolean(preview)); }}>
              {preview ? `Подтвердить импорт ${formatLabel}` : `Проверить${format ? ` ${formatLabel}` : ' файл'}`}
            </Button>
            {Boolean(preview?.conflictRows) && <Button onClick={retryPreview} disabled={loading}>Проверить повторно</Button>}
          </Stack>
        )}
        {result && (
          <Alert severity={result.errors > 0 ? 'warning' : 'success'} sx={{ mt: 2 }}>
            Импорт завершён. Клиенты: {result.clientsImported} · транзакции: {result.transactionsImported} · пропущено дубликатов: {result.duplicateRows} · ошибки: {result.errors}.
          </Alert>
        )}
      </Paper>

      <Paper sx={{ mt: 3, p: 3 }}>
        <Typography variant="h6" gutterBottom>
          Формат файла
        </Typography>
        <Typography variant="body2" color="text.secondary" paragraph>
          Файл должен содержать следующие столбцы:
        </Typography>
        <Typography variant="body2" color="text.secondary" paragraph>
          Для CSV автоматически распознаются разделители запятая, точка с запятой и табуляция,
          а также UTF-8, UTF-16 с BOM и Windows-1251.
        </Typography>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Поле</TableCell>
                <TableCell>Описание</TableCell>
                <TableCell>Обязательно</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              <TableRow>
                <TableCell>client_id</TableCell>
                <TableCell>Уникальный идентификатор клиента</TableCell>
                <TableCell>Да</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>full_name</TableCell>
                <TableCell>Полное имя клиента</TableCell>
                <TableCell>Нет</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>email</TableCell>
                <TableCell>Email клиента</TableCell>
                <TableCell>Нет</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>phone</TableCell>
                <TableCell>Телефон клиента</TableCell>
                <TableCell>Нет</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>transaction_id</TableCell>
                <TableCell>Идентификатор транзакции для повторного импорта. Строки без него импортируются при каждой загрузке файла.</TableCell>
                <TableCell>Нет</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>transaction_status</TableCell>
                <TableCell>Тип операции: <code>sale</code> (продажа), <code>refund</code> (возврат), <code>cancelled</code> (отмена). Для продаж сумма неотрицательная. Сумма возврата записывается со знаком минус. Без статуса действуют прежние правила учёта.</TableCell>
                <TableCell>Нет</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>transaction_date</TableCell>
                <TableCell>Дата транзакции</TableCell>
                <TableCell>Да</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>amount</TableCell>
                <TableCell>Сумма покупки</TableCell>
                <TableCell>Да</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>
    </Box>
  );
}
