import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { Client } from './entities/client.entity';
import { Transaction, TransactionStatus } from './entities/transaction.entity';
import { ImportBatch, ImportFormat } from './entities/import-batch.entity';
import { ImportHistoryQueryDto } from './dto/import-history-query.dto';
import * as csv from 'csv-parser';
import * as XLSX from 'xlsx';
import { Readable } from 'stream';

import { AuditContext, AuditService } from '../audit/audit.service';

const MAX_IMPORT_ROWS = 50_000;
const MAX_IMPORT_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const MAX_VALIDATION_ERRORS = 100;
const MAX_ITEMS_COUNT = 2_147_483_647;
const IMPORT_CHUNK_SIZE = 500;

interface ImportClientData {
  clientExternalId: string;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  clientType: string;
}

interface ImportTransactionData {
  transactionId: string | null;
  transactionStatus: TransactionStatus | null;
  clientExternalId: string;
  transactionDate: string;
  amount: number;
  itemsCount: number;
  paymentMethod: string | null;
}

type ImportRowStatus = 'new' | 'duplicate' | 'conflict';

@Injectable()
export class DataService {
  private readonly logger = new Logger(DataService.name);
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit?: AuditService,
  ) {}

  async importFromCSV(file: Express.Multer.File, userId: number, context?: AuditContext) {
    return this.runImport(userId, 'csv', context, async () => {
      this.validateFile(file, ['.csv']);
      return { rows: await this.parseCSV(file), date1904: false };
    });
  }

  async previewFromCSV(file: Express.Multer.File, userId: number) {
    this.validateFile(file, ['.csv']);
    const results = await this.parseCSV(file);
    return this.processImportData(results, userId);
  }

  private parseCSV(file: Express.Multer.File): Promise<Record<string, unknown>[]> {
    const results: Record<string, unknown>[] = [];
    const text = this.decodeCsv(file.buffer);
    const readableStream = Readable.from([text]);
    const parser = csv({
      separator: this.detectCsvSeparator(text),
      mapHeaders: ({ header }) => header?.replace(/^\uFEFF/, '').trim(),
    });

    return new Promise((resolve, reject) => {
      let settled = false;
      readableStream
        .pipe(parser)
        .on('data', (data) => {
          if (settled) return;
          results.push(data);
          if (results.length > MAX_IMPORT_ROWS) {
            settled = true;
            parser.destroy();
            reject(new BadRequestException(`Файл превышает лимит в ${MAX_IMPORT_ROWS} строк`));
          }
        })
        .on('end', () => {
          if (settled) return;
          resolve(results);
        })
        .on('error', () => {
          if (!settled) {
            reject(
              new BadRequestException(
                'Не удалось прочитать CSV. Проверьте кодировку и структуру файла.',
              ),
            );
          }
        });
    });
  }

  private decodeCsv(buffer: Buffer): string {
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(buffer.subarray(2));
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(buffer.subarray(2));
    }
    if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
      return new TextDecoder('utf-8').decode(buffer);
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      // Windows Excel commonly exports Cyrillic CSV as Windows-1251 without a BOM.
      return new TextDecoder('windows-1251').decode(buffer);
    }
  }

  private detectCsvSeparator(text: string): string {
    const firstLine = text.split(/\r?\n/, 1)[0] || '';
    const counts = new Map([
      [',', 0],
      [';', 0],
      ['\t', 0],
    ]);
    let quoted = false;
    for (let index = 0; index < firstLine.length; index += 1) {
      const character = firstLine[index];
      if (character === '"') {
        if (quoted && firstLine[index + 1] === '"') index += 1;
        else quoted = !quoted;
      } else if (!quoted && counts.has(character)) {
        counts.set(character, counts.get(character)! + 1);
      }
    }
    return [...counts.entries()].sort((left, right) => right[1] - left[1])[0][0];
  }

  async importFromExcel(file: Express.Multer.File, userId: number, context?: AuditContext) {
    const format = file.originalname.toLowerCase().endsWith('.xls') ? 'xls' : 'xlsx';
    return this.runImport(userId, format, context, async () => {
      this.validateFile(file, ['.xlsx', '.xls']);
      return this.readExcel(file);
    });
  }

  private async runImport(
    userId: number,
    format: ImportFormat,
    context: AuditContext | undefined,
    load: () => Promise<{ rows: Record<string, unknown>[]; date1904: boolean }>,
  ) {
    let rowsInFile: number | null = null;
    try {
      const { rows, date1904 } = await load();
      rowsInFile = rows.length;
      return await this.processImportData(rows, userId, date1904, { context, format });
    } catch (error) {
      const response = error instanceof ConflictException ? error.getResponse() : null;
      const counts =
        typeof response === 'object' && response !== null
          ? (response as { duplicateRows?: number; conflictRows?: number })
          : {};
      try {
        await this.dataSource.getRepository(ImportBatch).insert({
          ownerUserId: userId,
          format,
          status:
            error instanceof HttpException && error.getStatus() < 500 ? 'rejected' : 'failure',
          rowsInFile,
          transactionsImported: 0,
          duplicateRows: counts.duplicateRows ?? 0,
          conflictRows: counts.conflictRows ?? 0,
        });
      } catch {
        this.logger.warn('Не удалось записать неуспешную попытку импорта в историю.');
      }
      throw error;
    }
  }

  async previewFromExcel(file: Express.Multer.File, userId: number) {
    this.validateFile(file, ['.xlsx', '.xls']);
    const { rows, date1904 } = this.readExcel(file);
    return this.processImportData(rows, userId, date1904);
  }

  private readExcel(file: Express.Multer.File) {
    try {
      // Keep native Excel dates as serial numbers so that SSF can distinguish
      // Excel's nonexistent 1900-02-29 from real dates and honor date1904.
      const workbook = XLSX.read(file.buffer, { type: 'buffer', cellDates: false });
      const sheetName = workbook.SheetNames[0];
      if (!sheetName) {
        throw new BadRequestException('В книге Excel нет листа с данными');
      }

      const worksheet = workbook.Sheets[sheetName];
      const range = worksheet['!ref'] ? XLSX.utils.decode_range(worksheet['!ref']) : null;
      if (range && range.e.r > MAX_IMPORT_ROWS) {
        throw new BadRequestException(`Файл превышает лимит в ${MAX_IMPORT_ROWS} строк`);
      }
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet, {
        defval: '',
      });
      return { rows, date1904: !!workbook.Workbook?.WBProps?.date1904 };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(
        'Не удалось прочитать Excel. Проверьте формат и структуру файла.',
      );
    }
  }

  private validateFile(file: Express.Multer.File, allowedExtensions: string[]) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Файл пуст или не загружен');
    }
    if (file.size > MAX_IMPORT_FILE_SIZE_BYTES) {
      throw new BadRequestException('Размер файла не должен превышать 10 МБ');
    }

    const extension = file.originalname.slice(file.originalname.lastIndexOf('.')).toLowerCase();
    if (!allowedExtensions.includes(extension)) {
      throw new BadRequestException(`Ожидается файл формата ${allowedExtensions.join(' или ')}`);
    }
  }

  private async processImportData(
    data: Record<string, unknown>[],
    userId: number,
    date1904 = false,
    commit?: { context?: AuditContext; format: ImportFormat },
  ) {
    if (data.length === 0) {
      throw new BadRequestException('Файл не содержит строк с данными');
    }
    if (data.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException(`Файл превышает лимит в ${MAX_IMPORT_ROWS} строк`);
    }
    this.validateHeaders(Object.keys(data[0]));

    const clientsByExternalId = new Map<string, ImportClientData>();
    const transactions: ImportTransactionData[] = [];
    const validationErrors: string[] = [];
    let validationErrorCount = 0;

    data.forEach((row, index) => {
      const rowNumber = index + 2;
      const rowErrors: string[] = [];
      const clientIdValue = this.firstValue(row, ['client_id', 'clientId', 'id']);
      const clientExternalId = this.validatedString(clientIdValue, 'client_id', 255, rowErrors);
      const transactionIdValue = this.firstValue(row, ['transaction_id', 'transactionId']);
      if (typeof transactionIdValue === 'number' && !Number.isSafeInteger(transactionIdValue)) {
        rowErrors.push('transaction_id: укажите идентификатор текстом');
      }
      const transactionId = this.validatedString(
        transactionIdValue,
        'transaction_id',
        255,
        rowErrors,
      );
      const dateValue = this.firstValue(row, ['transaction_date', 'transactionDate', 'date']);
      const amountValue = this.firstValue(row, ['amount', 'sum']);
      const transactionDate = this.parseDate(dateValue, date1904);
      const amount = this.parseAmount(amountValue);
      const status = this.validatedString(
        this.firstValue(row, ['transaction_status', 'transactionStatus', 'status']),
        'transaction_status',
        9,
        rowErrors,
      )?.toLowerCase();
      const transactionStatus =
        status === 'sale' || status === 'refund' || status === 'cancelled' ? status : null;
      if (status && !transactionStatus)
        rowErrors.push('transaction_status: укажите sale, refund или cancelled');
      if (transactionStatus === 'sale' && amount !== null && amount < 0) {
        rowErrors.push('сумма покупки со статусом sale не может быть отрицательной');
      }
      const itemsCountValue = this.firstValue(row, ['items_count', 'itemsCount']);
      const itemsCount =
        itemsCountValue == null || itemsCountValue === ''
          ? 1
          : typeof itemsCountValue === 'number' ||
              (typeof itemsCountValue === 'string' &&
                /^\+?\d+(?:\.0+)?$/.test(itemsCountValue.trim()))
            ? Number(itemsCountValue)
            : NaN;
      // Validate every row, even when its client metadata will not be written.
      const fullName = this.validatedString(
        this.firstValue(row, ['full_name', 'fullName', 'name']),
        'full_name',
        255,
        rowErrors,
      );
      const email = this.validatedString(this.firstValue(row, ['email']), 'email', 255, rowErrors);
      const phone = this.validatedString(this.firstValue(row, ['phone']), 'phone', 50, rowErrors);
      const clientType =
        this.validatedString(
          this.firstValue(row, ['client_type', 'clientType']),
          'client_type',
          50,
          rowErrors,
        ) || 'individual';
      const paymentMethod = this.validatedString(
        this.firstValue(row, ['payment_method', 'paymentMethod']),
        'payment_method',
        50,
        rowErrors,
      );

      if (!clientExternalId) rowErrors.push('не указан client_id');
      if (!transactionDate) rowErrors.push('некорректная дата покупки');
      if (amount === null) {
        rowErrors.push(
          'сумма должна быть в допустимом диапазоне и содержать не более двух знаков после запятой',
        );
      }
      if (!Number.isInteger(itemsCount) || itemsCount < 1 || itemsCount > MAX_ITEMS_COUNT) {
        rowErrors.push(`items_count должен быть целым числом от 1 до ${MAX_ITEMS_COUNT}`);
      }

      if (rowErrors.length) {
        validationErrorCount += 1;
        if (validationErrors.length < MAX_VALIDATION_ERRORS) {
          validationErrors.push(`Строка ${rowNumber}: ${rowErrors.join(', ')}`);
        }
        return;
      }

      if (!clientExternalId || !transactionDate || amount === null) return;

      if (!clientsByExternalId.has(clientExternalId)) {
        clientsByExternalId.set(clientExternalId, {
          clientExternalId,
          fullName,
          email,
          phone,
          clientType,
        });
      }

      transactions.push({
        transactionId,
        transactionStatus,
        clientExternalId,
        transactionDate,
        amount: transactionStatus === 'refund' && amount !== 0 ? -Math.abs(amount) : amount,
        itemsCount,
        paymentMethod,
      });
    });

    if (validationErrorCount) {
      const omittedCount = validationErrorCount - validationErrors.length;
      const suffix = omittedCount ? ` Показаны первые ${MAX_VALIDATION_ERRORS} ошибки.` : '';
      throw new BadRequestException({
        message: `Импорт отменён: исправьте некорректные строки.${suffix}`,
        errors: validationErrors,
      });
    }

    if (!commit) {
      const { rows, counts } = await this.classifyImport(
        transactions,
        userId,
        this.dataSource.manager,
      );
      const dates = transactions.map((row) => row.transactionDate).sort();
      const sample = rows.slice(0, 10);
      for (const status of ['conflict', 'duplicate', 'new'] as const) {
        const representative = rows.find((row) => row.status === status);
        if (representative && !sample.some((row) => row.status === status)) {
          const index = sample.findIndex(
            (row) => sample.filter((item) => item.status === row.status).length > 1,
          );
          sample.splice(index, 1, representative);
        }
      }
      return {
        ...counts,
        clientsInFile: clientsByExternalId.size,
        transactionsInFile: transactions.length,
        dateFrom: dates[0],
        dateTo: dates[dates.length - 1],
        sampleRows: sample.map((row) => ({
          transactionId: row.transactionId,
          transactionStatus: row.transactionStatus,
          status: row.status,
          clientExternalId: row.clientExternalId,
          fullName: clientsByExternalId.get(row.clientExternalId)?.fullName || '',
          transactionDate: row.transactionDate,
          amount: row.amount,
          itemsCount: row.itemsCount,
        })),
      };
    }

    return this.dataSource.transaction(async (manager) => {
      if (transactions.some((row) => row.transactionId !== null)) {
        // Classify again after acquiring the owner's writer lock. The SELECT
        // then sees a preceding concurrent import even if the preview did not.
        await manager.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        await manager.query('SELECT pg_advisory_xact_lock($1::integer, $2::integer)', [
          0x52464e,
          userId,
        ]);
      }
      const { rows, counts } = await this.classifyImport(transactions, userId, manager);
      if (counts.conflictRows) {
        throw new ConflictException({
          message: 'Импорт отменён: найдены конфликты transaction_id. Повторите предпросмотр.',
          ...counts,
        });
      }
      const newRows = rows.filter((row) => row.status === 'new');
      const batch = await manager.getRepository(ImportBatch).save({
        ownerUserId: userId,
        format: commit.format,
        status: 'success',
        rowsInFile: data.length,
        transactionsImported: newRows.length,
        duplicateRows: counts.duplicateRows,
        conflictRows: counts.conflictRows,
      });
      const clientsRepository = manager.getRepository(Client);
      const transactionsRepository = manager.getRepository(Transaction);
      const externalIds = [...new Set(newRows.map((row) => row.clientExternalId))].sort();
      const existingClients: Client[] = [];
      for (let offset = 0; offset < externalIds.length; offset += IMPORT_CHUNK_SIZE) {
        existingClients.push(
          ...(await clientsRepository.find({
            where: {
              ownerUserId: userId,
              clientExternalId: In(externalIds.slice(offset, offset + IMPORT_CHUNK_SIZE)),
            },
          })),
        );
      }
      const clientIdMap = new Map(
        existingClients.map((client) => [client.clientExternalId, client.id]),
      );
      const newClientData = externalIds
        .filter((externalId) => !clientIdMap.has(externalId))
        .map((externalId) => ({ ...clientsByExternalId.get(externalId)!, ownerUserId: userId }));

      let clientsImported = 0;
      // The UNIQUE(owner_user_id, client_external_id) index resolves concurrent
      // creation. A deterministic insertion order avoids conflicting lock order.
      for (let offset = 0; offset < newClientData.length; offset += IMPORT_CHUNK_SIZE) {
        const inserted = await clientsRepository
          .createQueryBuilder()
          .insert()
          .into(Client)
          .values(newClientData.slice(offset, offset + IMPORT_CHUNK_SIZE))
          .orIgnore()
          .returning('id')
          .execute();
        clientsImported += inserted.raw.length;
      }
      // Re-read after ON CONFLICT so purchases also link to rows inserted by
      // another committed import; never overwrite existing client metadata.
      clientIdMap.clear();
      for (let offset = 0; offset < externalIds.length; offset += IMPORT_CHUNK_SIZE) {
        const resolvedClients = await clientsRepository.find({
          where: {
            ownerUserId: userId,
            clientExternalId: In(externalIds.slice(offset, offset + IMPORT_CHUNK_SIZE)),
          },
        });
        resolvedClients.forEach((client) => clientIdMap.set(client.clientExternalId, client.id));
      }
      if (externalIds.some((externalId) => !clientIdMap.has(externalId))) {
        throw new Error('Не удалось сопоставить клиентов с транзакциями');
      }

      const transactionEntities = newRows.map((transaction) =>
        transactionsRepository.create({
          clientId: clientIdMap.get(transaction.clientExternalId)!,
          importBatchId: batch.id,
          ...(transaction.transactionStatus
            ? { transactionStatus: transaction.transactionStatus }
            : {}),
          ...(transaction.transactionId === null
            ? {}
            : { importOwnerUserId: userId, externalTransactionId: transaction.transactionId }),
          // TypeORM's PostgreSQL DATE transformer accepts a calendar string;
          // using it avoids conversion through the server's local time zone.
          transactionDate: transaction.transactionDate as unknown as Date,
          amount: transaction.amount,
          itemsCount: transaction.itemsCount,
          paymentMethod: transaction.paymentMethod,
        }),
      );
      if (transactionEntities.length) {
        await transactionsRepository.save(transactionEntities, { chunk: IMPORT_CHUNK_SIZE });
      }
      await this.audit?.append(
        {
          type: 'IMPORT_COMMIT',
          outcome: 'success',
          context: commit.context,
          metadata: { format: commit.format, rows: transactionEntities.length },
        },
        manager,
      );

      return {
        ...counts,
        importBatchId: batch.id,
        clientsImported,
        transactionsImported: transactionEntities.length,
        errors: 0,
      };
    });
  }

  private async classifyImport(
    transactions: ImportTransactionData[],
    userId: number,
    manager: EntityManager,
  ) {
    const signature = (row: ImportTransactionData) =>
      JSON.stringify([
        row.clientExternalId,
        row.transactionDate,
        Number(row.amount),
        row.itemsCount,
        row.paymentMethod,
        row.transactionStatus ?? null,
      ]);
    const incoming = new Map<string, string>();
    const inconsistent = new Set<string>();
    for (const row of transactions) {
      if (row.transactionId === null) continue;
      const key = signature(row);
      const initial = incoming.get(row.transactionId);
      if (initial === undefined) incoming.set(row.transactionId, key);
      else if (initial !== key) inconsistent.add(row.transactionId);
    }

    const stored = new Map<string, string>();
    if (incoming.size) {
      const existing: ImportTransactionData[] = await manager.query(
        `SELECT txn.external_transaction_id AS "transactionId",
                client.client_external_id AS "clientExternalId",
                to_char(txn.transaction_date, 'YYYY-MM-DD') AS "transactionDate",
                txn.amount, txn.items_count AS "itemsCount", txn.payment_method AS "paymentMethod",
                txn.transaction_status AS "transactionStatus"
           FROM transactions txn
           JOIN clients client ON client.id = txn.client_id
          WHERE txn.import_owner_user_id = $1 AND txn.external_transaction_id = ANY($2::varchar[])`,
        [userId, [...incoming.keys()]],
      );
      for (const row of existing) stored.set(row.transactionId!, signature(row));
    }

    const seen = new Set<string>();
    const counts = { newRows: 0, duplicateRows: 0, conflictRows: 0 };
    const rows = transactions.map((row) => {
      const id = row.transactionId;
      let status: ImportRowStatus = 'new';
      if (id !== null) {
        const existing = stored.get(id);
        if (existing !== undefined) status = existing === signature(row) ? 'duplicate' : 'conflict';
        else if (inconsistent.has(id)) status = 'conflict';
        else if (seen.has(id)) status = 'duplicate';
        seen.add(id);
      }
      counts[`${status}Rows`]++;
      return { ...row, status };
    });
    return { rows, counts };
  }

  async getImportHistory({ page, pageSize }: ImportHistoryQueryDto, userId: number) {
    const [items, total] = await this.dataSource.getRepository(ImportBatch).findAndCount({
      select: {
        id: true,
        createdAt: true,
        format: true,
        status: true,
        rowsInFile: true,
        transactionsImported: true,
        duplicateRows: true,
        conflictRows: true,
      },
      where: { ownerUserId: userId },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return { items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  private firstValue(row: Record<string, unknown>, names: string[]) {
    const aliases = new Set(names.map((name) => name.toLowerCase()));
    const matchingKey = Object.keys(row).find((key) => aliases.has(key.trim().toLowerCase()));
    if (matchingKey !== undefined) {
      const value = row[matchingKey];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    for (const name of names) {
      const value = row[name];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return undefined;
  }

  private validateHeaders(headers: string[]) {
    const normalizedHeaders = new Set(headers.map((header) => header.trim().toLowerCase()));
    const requiredColumns = [
      { names: ['client_id', 'clientId', 'id'], label: 'идентификатор клиента' },
      { names: ['transaction_date', 'transactionDate', 'date'], label: 'дата покупки' },
      { names: ['amount', 'sum'], label: 'сумма покупки' },
    ];
    const missingColumns = requiredColumns
      .filter((column) => !column.names.some((name) => normalizedHeaders.has(name.toLowerCase())))
      .map((column) => column.label);

    if (missingColumns.length) {
      throw new BadRequestException(
        `В файле отсутствуют обязательные столбцы: ${missingColumns.join(', ')}.`,
      );
    }
  }

  private validatedString(
    value: unknown,
    field: string,
    limit: number,
    errors: string[],
  ): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) {
      errors.push(`${field}: ожидается текст или число`);
      return null;
    }
    const text = String(value).trim();
    if (text.includes('\u0000')) errors.push(`${field}: обнаружен недопустимый нулевой символ`);
    if ([...text].length > limit)
      errors.push(`${field}: длина не должна превышать ${limit} символов`);
    return text || null;
  }

  private parseAmount(value: unknown): number | null {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    // Validate the decimal representation rather than multiplying a large
    // binary float by 100 (which can introduce sub-cent rounding artifacts).
    const text = String(value).trim();
    if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(text)) return null;
    const amount = Number(text);
    return Number.isFinite(amount) && Math.abs(amount) <= 99_999_999.99 ? amount : null;
  }

  private parseDate(value: unknown, date1904: boolean): string | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      const parts = XLSX.SSF.parse_date_code(value, { date1904 });
      return parts ? this.calendarDate(parts.y, parts.m, parts.d) : null;
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return this.calendarDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
    }
    if (typeof value !== 'string') return null;
    const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    return isoDate
      ? this.calendarDate(Number(isoDate[1]), Number(isoDate[2]), Number(isoDate[3]))
      : null;
  }

  private calendarDate(year: number, month: number, day: number): string | null {
    if (year < 1 || year > 9999) return null;
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return date.toISOString().slice(0, 10);
  }

  async getClients(query: { page?: number; pageSize?: number; search?: string }, userId: number) {
    const page = query.page || 1;
    const pageSize = query.pageSize || 25;
    const qb = this.dataSource.getRepository(Client).createQueryBuilder('client');
    qb.where('client.ownerUserId = :userId', { userId });
    if (query.search?.trim()) {
      qb.andWhere(
        '(client.fullName ILIKE :search OR client.clientExternalId ILIKE :search OR client.email ILIKE :search)',
        {
          search: `%${query.search.trim()}%`,
        },
      );
    }
    const [items, total] = await qb
      .orderBy('client.id', 'ASC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();
    return { items, page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
  }

  async getTransactions(
    query: {
      page?: number;
      pageSize?: number;
      search?: string;
      clientId?: number;
      dateFrom?: string;
      dateTo?: string;
    },
    userId: number,
  ) {
    if (query.dateFrom && query.dateTo && query.dateFrom > query.dateTo) {
      throw new BadRequestException('Начальная дата фильтра должна быть раньше конечной');
    }
    const page = query.page || 1;
    const pageSize = query.pageSize || 25;
    const qb = this.dataSource
      .getRepository(Transaction)
      .createQueryBuilder('transaction')
      .innerJoin('transaction.client', 'client');
    qb.where('client.ownerUserId = :userId', { userId });
    if (query.clientId)
      qb.andWhere('transaction.clientId = :clientId', { clientId: query.clientId });
    if (query.dateFrom)
      qb.andWhere('transaction.transactionDate >= :dateFrom', { dateFrom: query.dateFrom });
    if (query.dateTo)
      qb.andWhere('transaction.transactionDate <= :dateTo', { dateTo: query.dateTo });
    if (query.search?.trim()) {
      qb.andWhere('(client.fullName ILIKE :search OR client.clientExternalId ILIKE :search)', {
        search: `%${query.search.trim()}%`,
      });
    }
    const [items, total] = await qb
      .orderBy('transaction.transactionDate', 'DESC')
      .addOrderBy('transaction.id', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();
    return {
      items: items.map((transaction) => ({ ...transaction, amount: Number(transaction.amount) })),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getClientStats(userId: number) {
    const clientsRepository = this.dataSource.getRepository(Client);
    const transactionsRepository = this.dataSource.getRepository(Transaction);
    const totalClients = await clientsRepository.count({ where: { ownerUserId: userId } });
    const totalTransactions = await transactionsRepository
      .createQueryBuilder('transaction')
      .innerJoin('transaction.client', 'client')
      .where('client.ownerUserId = :userId', { userId })
      .getCount();
    const totalRevenue = await transactionsRepository
      .createQueryBuilder('transaction')
      .innerJoin('transaction.client', 'client')
      .select('SUM(transaction.amount)', 'total')
      .where('client.ownerUserId = :userId', { userId })
      .getRawOne();

    return {
      totalClients,
      totalTransactions,
      totalRevenue: totalRevenue?.total || 0,
    };
  }
}
