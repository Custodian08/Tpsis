import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as XLSX from 'xlsx';
import { DataService } from './data.service';
import { Client } from './entities/client.entity';
import { ImportBatch } from './entities/import-batch.entity';

describe('DataService imports', () => {
  let service: DataService;
  let dataSource: { transaction: jest.Mock; getRepository: jest.Mock };
  let batches: { save: jest.Mock; insert: jest.Mock };
  let clients: { find: jest.Mock; createQueryBuilder: jest.Mock };
  let insert: {
    insert: jest.Mock;
    into: jest.Mock;
    values: jest.Mock;
    orIgnore: jest.Mock;
    returning: jest.Mock;
    execute: jest.Mock;
  };
  let savedClients: Array<{
    id: number;
    ownerUserId: number;
    clientExternalId: string;
    fullName?: string;
  }>;
  let transactions: { create: jest.Mock; save: jest.Mock };

  beforeEach(() => {
    savedClients = [];
    insert = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => {
        const values = insert.values.mock.calls.at(-1)[0];
        const added = values.map((value) => ({ ...value, id: savedClients.length + 1 }));
        added.forEach((value, index) => {
          value.id += index;
        });
        savedClients.push(...added);
        return { raw: added.map(({ id }) => ({ id })) };
      }),
    };
    clients = {
      find: jest.fn(async ({ where }) =>
        savedClients.filter(
          (row) =>
            row.ownerUserId === where.ownerUserId &&
            where.clientExternalId.value.includes(row.clientExternalId),
        ),
      ),
      createQueryBuilder: jest.fn(() => insert),
    };
    transactions = {
      create: jest.fn((value) => value),
      save: jest.fn(async (values) => values),
    };
    batches = {
      save: jest.fn(async (value) => ({ ...value, id: 1 })),
      insert: jest.fn(),
    };
    dataSource = {
      getRepository: jest.fn(() => batches),
      transaction: jest.fn(async (callback) =>
        callback({
          getRepository: (entity: unknown) =>
            entity === ImportBatch ? batches : entity === Client ? clients : transactions,
        }),
      ),
    };
    service = new DataService(dataSource as unknown as DataSource);
  });

  it('records import provenance and normalizes a typed refund', async () => {
    const buffer = Buffer.from(
      'client_id,transaction_date,amount,transaction_status\nc1,2026-03-01,10, Refund ',
    );
    const file = {
      originalname: 'transactions.csv',
      size: buffer.length,
      buffer,
    } as Express.Multer.File;
    await expect(service.importFromCSV(file, 42)).resolves.toMatchObject({
      importBatchId: 1,
      transactionsImported: 1,
    });
    expect(batches.save).toHaveBeenCalledWith(
      expect.objectContaining({ ownerUserId: 42, status: 'success', rowsInFile: 1 }),
    );
    expect(transactions.create).toHaveBeenCalledWith(
      expect.objectContaining({ importBatchId: 1, transactionStatus: 'refund', amount: -10 }),
    );
  });

  it('rejects a negative explicit sale and records no imported transactions', async () => {
    const buffer = Buffer.from(
      'client_id,transaction_date,amount,transaction_status\nc1,2026-03-01,-10,sale',
    );
    const file = {
      originalname: 'transactions.csv',
      size: buffer.length,
      buffer,
    } as Express.Multer.File;
    await expect(service.importFromCSV(file, 42)).rejects.toBeInstanceOf(BadRequestException);
    expect(batches.insert).toHaveBeenCalledWith(
      expect.objectContaining({ ownerUserId: 42, status: 'rejected', transactionsImported: 0 }),
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('imports CSV and creates one client for repeated external IDs', async () => {
    const content = [
      'client_id,transaction_date,amount,full_name',
      'c-1,2026-03-01,12.50,Алексей',
      'c-1,2026-03-02,7.25,Алексей',
    ].join('\n');
    const buffer = Buffer.from(content, 'utf8');

    const result = await service.importFromCSV(
      {
        originalname: 'transactions.csv',
        size: buffer.length,
        buffer,
      } as Express.Multer.File,
      42,
    );

    expect(result).toEqual({
      importBatchId: 1,
      clientsImported: 1,
      transactionsImported: 2,
      errors: 0,
      newRows: 2,
      duplicateRows: 0,
      conflictRows: 0,
    });
    expect(insert.execute).toHaveBeenCalledTimes(1);
    expect(insert.values.mock.calls[0][0][0].ownerUserId).toBe(42);
    expect(insert.orIgnore).toHaveBeenCalledTimes(1);
    expect(insert.returning).toHaveBeenCalledWith('id');
    expect(transactions.save).toHaveBeenCalledTimes(1);
    expect(transactions.save.mock.calls[0][0]).toHaveLength(2);
  });

  it('previews CSV rows without writing them to the database', async () => {
    const content = [
      'client_id,transaction_date,amount,full_name',
      'c-1,2026-03-01,12.50,Алексей',
      'c-1,2026-03-02,7.25,Алексей',
    ].join('\n');
    const buffer = Buffer.from(content, 'utf8');

    const preview = await service.previewFromCSV(
      {
        originalname: 'transactions.csv',
        size: buffer.length,
        buffer,
      } as Express.Multer.File,
      42,
    );

    expect(preview).toMatchObject({
      clientsInFile: 1,
      transactionsInFile: 2,
      dateFrom: '2026-03-01',
      dateTo: '2026-03-02',
    });
    expect('sampleRows' in preview && preview.sampleRows).toHaveLength(2);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('reads Windows-1251 semicolon-separated CSV exported from a Cyrillic spreadsheet', async () => {
    const buffer = Buffer.concat([
      Buffer.from('client_id;transaction_date;amount;full_name\nc-2;2026-03-04;15.00;', 'ascii'),
      Buffer.from([0xc0, 0xeb, 0xe5, 0xea, 0xf1, 0xe5, 0xe9]), // Алексей in Windows-1251
      Buffer.from('\n', 'ascii'),
    ]);
    const preview = await service.previewFromCSV(
      {
        originalname: 'transactions.csv',
        size: buffer.length,
        buffer,
      } as Express.Multer.File,
      42,
    );

    expect('sampleRows' in preview && preview.sampleRows[0].fullName).toBe('Алексей');
    expect('clientsInFile' in preview && preview.clientsInFile).toBe(1);
  });

  it('reads UTF-16LE BOM CSV using a tab separator', async () => {
    const text = 'client_id\ttransaction_date\tamount\nc-3\t2026-03-05\t8.25\n';
    const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    const preview = await service.previewFromCSV(
      {
        originalname: 'transactions.csv',
        size: buffer.length,
        buffer,
      } as Express.Multer.File,
      42,
    );

    expect(preview).toMatchObject({ clientsInFile: 1, transactionsInFile: 1 });
  });

  it('imports Excel rows through the same validation and storage transaction', async () => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['client_id', 'transaction_date', 'amount', 'items_count'],
      ['excel-1', '2026-04-15', '31.40', 2],
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, 'Transactions');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const result = await service.importFromExcel(
      {
        originalname: 'transactions.xlsx',
        size: buffer.length,
        buffer,
      } as Express.Multer.File,
      42,
    );

    expect(result).toEqual({
      importBatchId: 1,
      clientsImported: 1,
      transactionsImported: 1,
      errors: 0,
      newRows: 1,
      duplicateRows: 0,
      conflictRows: 0,
    });
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid row before opening a database transaction', async () => {
    const content = 'client_id,transaction_date,amount\nc-1,2026-02-30,15.00';
    const buffer = Buffer.from(content, 'utf8');

    await expect(
      service.importFromCSV(
        {
          originalname: 'transactions.csv',
          size: buffer.length,
          buffer,
        } as Express.Multer.File,
        42,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('rejects a file whose extension does not match the import format', async () => {
    await expect(
      service.importFromCSV(
        {
          originalname: 'transactions.txt',
          size: 4,
          buffer: Buffer.from('data'),
        } as Express.Multer.File,
        42,
      ),
    ).rejects.toThrow('Ожидается файл формата .csv');
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  function csvFile(content: string): Express.Multer.File {
    const buffer = Buffer.from(content, 'utf8');
    return { originalname: 'testing.csv', size: buffer.length, buffer } as Express.Multer.File;
  }

  function excelFile(rows: unknown[][], date1904 = false): Express.Multer.File {
    const workbook = XLSX.utils.book_new();
    workbook.Workbook = { WBProps: { date1904 } };
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Transactions');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return { originalname: 'testing.xlsx', size: buffer.length, buffer } as Express.Multer.File;
  }

  it.each([
    ['2026-02-30', 'невозможный день'],
    ['02/30/2026', 'не ISO'],
    ['2026-03-01T12:00:00Z', 'дата со временем'],
    ['0000-01-01', 'несуществующий год'],
  ])('rejects invalid CSV date %s (%s) in preview and import', async (date) => {
    const file = csvFile(`client_id,transaction_date,amount\nc-1,${date},15.00`);
    await expect(service.previewFromCSV(file, 42)).rejects.toThrow(BadRequestException);
    await expect(service.importFromCSV(file, 42)).rejects.toThrow(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['client_id', 256],
    ['full_name', 256],
    ['email', 256],
    ['phone', 51],
    ['client_type', 51],
    ['payment_method', 51],
  ])('rejects SQL limit violations in %s even on a repeated client', async (field, length) => {
    const headers = [
      'client_id',
      'transaction_date',
      'amount',
      'full_name',
      'email',
      'phone',
      'client_type',
      'payment_method',
    ];
    const first = ['a', '2026-03-01', '1.00', 'Name', '', '', '', ''];
    const second = [...first];
    second[headers.indexOf(field)] = 'я'.repeat(length);
    const file = csvFile([headers, first, second].map((row) => row.join(',')).join('\n'));
    await expect(service.previewFromCSV(file, 42)).rejects.toThrow(BadRequestException);
    await expect(service.importFromCSV(file, 42)).rejects.toThrow(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('accepts 255 Unicode code points and rejects a null character', async () => {
    const name = '😀'.repeat(255);
    const file = csvFile(`client_id,transaction_date,amount,full_name\nc,2026-03-01,1,${name}`);
    const preview = await service.previewFromCSV(file, 42);
    expect('sampleRows' in preview && preview.sampleRows[0].fullName).toBe(name);
    const invalid = csvFile(
      'client_id,transaction_date,amount,full_name\nc,2026-03-01,1,bad\u0000name',
    );
    await expect(service.previewFromCSV(invalid, 42)).rejects.toThrow(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it.each([0, 2147483648, 1.5, true])('rejects invalid items_count %s in Excel', async (items) => {
    const file = excelFile([
      ['client_id', 'transaction_date', 'amount', 'items_count'],
      ['c', '2026-03-01', 1, items],
    ]);
    await expect(service.previewFromExcel(file, 42)).rejects.toThrow(BadRequestException);
    await expect(service.importFromExcel(file, 42)).rejects.toThrow(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it.each([true, false, 1.001, 100000000])(
    'rejects invalid Excel monetary amount %s',
    async (amount) => {
      const file = excelFile([
        ['client_id', 'transaction_date', 'amount'],
        ['c', '2026-03-01', amount],
      ]);
      await expect(service.previewFromExcel(file, 42)).rejects.toThrow(BadRequestException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    },
  );

  it.each(['client_id', 'full_name', 'payment_method', 'transaction_date'])(
    'rejects Excel booleans in %s',
    async (field) => {
      const headers = ['client_id', 'transaction_date', 'amount', 'full_name', 'payment_method'];
      const row: unknown[] = ['c', '2026-03-01', 1, 'Name', 'Card'];
      row[headers.indexOf(field)] = true;
      await expect(service.previewFromExcel(excelFile([headers, row]), 42)).rejects.toThrow(
        BadRequestException,
      );
      expect(dataSource.transaction).not.toHaveBeenCalled();
    },
  );

  it('accepts exact cents including high values, maximum items and negative monetary amounts', async () => {
    const file = excelFile([
      ['client_id', 'transaction_date', 'amount', 'items_count'],
      ['c', '2026-03-01', 67108864.01, 2147483647],
      ['c', '2026-03-02', -99999999.99, 1],
    ]);
    const preview = await service.previewFromExcel(file, 42);
    expect('sampleRows' in preview && preview.sampleRows).toMatchObject([
      { amount: 67108864.01, itemsCount: 2147483647 },
      { amount: -99999999.99, itemsCount: 1 },
    ]);
    const result = await service.importFromExcel(file, 42);
    expect(result).toMatchObject({ transactionsImported: 2 });
    expect(transactions.save.mock.calls[0][0]).toMatchObject([
      { transactionDate: '2026-03-01', amount: 67108864.01, itemsCount: 2147483647 },
      { transactionDate: '2026-03-02', amount: -99999999.99, itemsCount: 1 },
    ]);
  });

  it('reads real Excel date cells, respects the date epoch, and rejects the nonexistent leap day', async () => {
    const nativeDate = excelFile([
      ['client_id', 'transaction_date', 'amount'],
      ['c', new Date(2026, 2, 1), 1],
    ]);
    expect(await service.previewFromExcel(nativeDate, 42)).toMatchObject({
      dateFrom: '2026-03-01',
    });
    const serial1904 = excelFile(
      [
        ['client_id', 'transaction_date', 'amount'],
        ['c', 1, 1],
      ],
      true,
    );
    expect(await service.previewFromExcel(serial1904, 42)).toMatchObject({
      dateFrom: '1904-01-02',
    });
    const fakeLeap = excelFile([
      ['client_id', 'transaction_date', 'amount'],
      ['c', 60, 1],
    ]);
    await expect(service.previewFromExcel(fakeLeap, 42)).rejects.toThrow(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('re-reads concurrently inserted clients, retains metadata and counts only actual insertions', async () => {
    savedClients = [{ id: 100, ownerUserId: 99, clientExternalId: 'b' }];
    insert.execute.mockImplementationOnce(async () => {
      // Another transaction has won the race to create "a" for this owner.
      savedClients.push({ id: 11, ownerUserId: 42, clientExternalId: 'a', fullName: 'Winner' });
      savedClients.push({ id: 12, ownerUserId: 42, clientExternalId: 'b', fullName: 'New B' });
      return { raw: [{ id: 12 }] };
    });
    const file = csvFile(
      'client_id,transaction_date,amount,full_name\nb,2026-03-02,2,New B\na,2026-03-01,1,Loser\na,2026-03-03,3,Other',
    );
    const result = await service.importFromCSV(file, 42);
    expect(result).toEqual({
      importBatchId: 1,
      clientsImported: 1,
      transactionsImported: 3,
      errors: 0,
      newRows: 3,
      duplicateRows: 0,
      conflictRows: 0,
    });
    expect(insert.values.mock.calls[0][0].map((value) => value.clientExternalId)).toEqual([
      'a',
      'b',
    ]);
    expect(clients.find.mock.calls.map(([options]) => options.where.ownerUserId)).toEqual([42, 42]);
    expect(transactions.save.mock.calls[0][0].map((transaction) => transaction.clientId)).toEqual([
      12, 11, 11,
    ]);
    expect(savedClients.find((client) => client.id === 11).fullName).toBe('Winner');
  });

  it('does not insert or overwrite already known clients', async () => {
    savedClients = [{ id: 21, ownerUserId: 42, clientExternalId: 'c', fullName: 'Existing' }];
    const file = csvFile(
      'client_id,transaction_date,amount,items_count,full_name\nc,2026-03-01,1,1.0,New',
    );
    const result = await service.importFromCSV(file, 42);
    expect(result).toEqual({
      importBatchId: 1,
      clientsImported: 0,
      transactionsImported: 1,
      errors: 0,
      newRows: 1,
      duplicateRows: 0,
      conflictRows: 0,
    });
    expect(clients.createQueryBuilder).not.toHaveBeenCalled();
    expect(transactions.save.mock.calls[0][0]).toMatchObject([{ clientId: 21, itemsCount: 1 }]);
    expect(savedClients[0].fullName).toBe('Existing');
  });

  it('inserts and reads large client sets in bounded, globally ordered chunks', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `c-${String(i).padStart(3, '0')}`);
    const file = csvFile(
      [
        'client_id,transaction_date,amount',
        ...[...ids].reverse().map((id) => `${id},2026-03-01,1`),
      ].join('\n'),
    );
    const result = await service.importFromCSV(file, 42);
    expect(result).toEqual({
      importBatchId: 1,
      clientsImported: 501,
      transactionsImported: 501,
      errors: 0,
      newRows: 501,
      duplicateRows: 0,
      conflictRows: 0,
    });
    expect(insert.values.mock.calls.map(([batch]) => batch.length)).toEqual([500, 1]);
    expect(
      insert.values.mock.calls.flatMap(([batch]) => batch.map((value) => value.clientExternalId)),
    ).toEqual(ids);
    expect(
      clients.find.mock.calls.map(([options]) => options.where.clientExternalId.value.length),
    ).toEqual([500, 1, 500, 1]);
  });
});
