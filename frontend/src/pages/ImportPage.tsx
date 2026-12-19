import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  Typography,
  Paper,
  Button,
  TextField,
  Alert,
  CircularProgress,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
} from '@mui/material';
import { Upload as UploadIcon } from '@mui/icons-material';
import { dataService } from '../services/data.service';
import { ImportPreview, ImportResult } from '../types';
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
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const setCheckedPreview = (value: VerifiedPreview | null) => {
    previewRef.current = value;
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
      <Typography variant="h4" gutterBottom>
        Импорт данных
      </Typography>
      <Typography variant="body1" color="text.secondary" gutterBottom>
        Сначала проверьте файл и пример строк, затем подтвердите сохранение данных в базе
      </Typography>

      <Paper sx={{ mt: 3, p: 3 }}>
        <Typography variant="h6" gutterBottom>
          Загрузка файла
        </Typography>

        <TextField
          type="file"
          fullWidth
          label="Файл с данными"
          onChange={handleFileChange}
          inputRef={inputRef}
          disabled={loading}
          InputLabelProps={{ shrink: true }}
          inputProps={{ accept: '.csv,.xlsx,.xls', 'aria-label': 'Выберите файл CSV или Excel' }}
          sx={{ mb: 2 }}
        />

        {file && (
          <Alert severity="info" sx={{ mb: 2 }}>
            Выбран файл: {file.name} ({(file.size / 1024).toFixed(2)} KB)
          </Alert>
        )}

        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, mt: 2 }}>
          <Button
            variant="contained"
            startIcon={<UploadIcon />}
            onClick={() => void runOperation('csv', Boolean(preview))}
            disabled={!file || getFileFormat(file) !== 'csv' || loading || Boolean(result) || Boolean(preview?.conflictRows)}
            aria-busy={loading}
          >
            {result ? 'Импорт завершён' : preview ? 'Подтвердить импорт CSV' : 'Проверить CSV'}
          </Button>
          <Button
            variant="outlined"
            startIcon={<UploadIcon />}
            onClick={() => void runOperation('excel', Boolean(preview))}
            disabled={!file || getFileFormat(file) !== 'excel' || loading || Boolean(result) || Boolean(preview?.conflictRows)}
            aria-busy={loading}
          >
            {result ? 'Импорт завершён' : preview ? 'Подтвердить импорт Excel' : 'Проверить Excel'}
          </Button>
          {preview && preview.conflictRows > 0 && (
            <Button onClick={retryPreview} disabled={loading}>Проверить повторно</Button>
          )}
          {file && (
            <Button variant="text" disabled={loading} onClick={clearSelection}>
              Выбрать другой файл
            </Button>
          )}
        </Box>

        {loading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2 }}>
            <CircularProgress />
          </Box>
        )}

        {error && (
          <Alert severity="error" sx={{ mt: 2 }} action={file ? <Button color="inherit" size="small" disabled={loading} onClick={retryPreview}>Повторить проверку</Button> : undefined}>
            <span style={{ whiteSpace: 'pre-line' }}>{error}</span>
          </Alert>
        )}

        {preview && (
          <Box sx={{ mt: 3 }}>
            <Alert severity={preview.conflictRows > 0 ? 'error' : 'info'} sx={{ mb: 2 }}>
              Файл проверен. Найдено клиентов: {preview.clientsInFile};
              {' '}транзакций: {preview.transactionsInFile}; период: {preview.dateFrom} — {preview.dateTo}.
              {' '}Новых строк: {preview.newRows}; дубликатов: {preview.duplicateRows}; конфликтов: {preview.conflictRows}.
              {' '}{preview.conflictRows > 0
                ? 'Для одного ID указаны разные данные транзакции. Исправьте файл и проверьте его снова.'
                : 'Дубликаты с тем же ID транзакции будут пропущены.'}
            </Alert>
            <TableContainer component={Paper} variant="outlined">
              <Table size="small" aria-label="Пример данных перед импортом">
                <TableHead>
                  <TableRow>
                    <TableCell>ID клиента</TableCell>
                    <TableCell>ID транзакции</TableCell>
                    <TableCell>Статус</TableCell>
                    <TableCell>Имя</TableCell>
                    <TableCell>Дата</TableCell>
                    <TableCell align="right">Сумма, BYN</TableCell>
                    <TableCell align="right">Товары</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {preview.sampleRows.map((row, index) => (
                    <TableRow key={`${row.clientExternalId}-${row.transactionDate}-${index}`}>
                      <TableCell>{row.clientExternalId}</TableCell>
                      <TableCell>{row.transactionId ?? '—'}</TableCell>
                      <TableCell>{rowStatusLabels[row.status]}</TableCell>
                      <TableCell>{row.fullName || '—'}</TableCell>
                      <TableCell>{row.transactionDate}</TableCell>
                      <TableCell align="right">{row.amount.toFixed(2)}</TableCell>
                      <TableCell align="right">{row.itemsCount}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            {preview.transactionsInFile > preview.sampleRows.length && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                Показаны первые {preview.sampleRows.length} строк.
              </Typography>
            )}
          </Box>
        )}

        {result && (
          <Alert severity={result.errors > 0 ? 'warning' : 'success'} sx={{ mt: 2 }}>
            Импорт завершён: клиентов — {result.clientsImported}, транзакций — {result.transactionsImported}, пропущено дубликатов — {result.duplicateRows}, ошибок — {result.errors}.
          </Alert>
        )}
      </Paper>

      {result && (
        <Paper sx={{ mt: 3, p: 3 }}>
          <Typography variant="h6" gutterBottom>
            Результаты импорта
          </Typography>
          <TableContainer>
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>Показатель</TableCell>
                  <TableCell align="right">Значение</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                <TableRow>
                  <TableCell>Импортировано клиентов</TableCell>
                  <TableCell align="right">{result.clientsImported}</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Импортировано транзакций</TableCell>
                  <TableCell align="right">{result.transactionsImported}</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Пропущено дубликатов</TableCell>
                  <TableCell align="right">{result.duplicateRows}</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Ошибок</TableCell>
                  <TableCell align="right">{result.errors}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </TableContainer>
        </Paper>
      )}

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
