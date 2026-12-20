import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import * as XLSX from 'xlsx';

const { Client } = pg;
const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const databaseDir = path.join(backendDir, 'database');
const qaDatabase = `rfm_e2e_${Date.now()}_${randomBytes(4).toString('hex')}`;
const dbConfig = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USERNAME || 'postgres',
  password: process.env.DB_PASSWORD,
  connectionTimeoutMillis: 5000,
};
const admin = new Client({ ...dbConfig, database: process.env.DB_MAINTENANCE_DATABASE || 'postgres' });
let created = false;
let app;
let testCount = 0;

function check(condition, description) {
  assert.ok(condition, description);
  testCount += 1;
  console.log(`PASS ${description}`);
}

async function expectStatus(response, status, description) {
  if (response.status !== status) {
    const body = await response.text();
    throw new Error(`${description}: expected HTTP ${status}, received ${response.status}: ${body.slice(0, 250)}`);
  }
  testCount += 1;
  console.log(`PASS ${description}`);
}

async function readJson(response) {
  return response.json();
}

function authCookie(response) {
  const value = response.headers.get('set-cookie') || '';
  const cookie = value.split(';', 1)[0];
  assert.match(cookie, /^rfm_access_token=/, 'auth cookie should be present');
  return cookie;
}

async function request(baseUrl, route, { cookie, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (cookie) headers.set('Cookie', cookie);
  return fetch(`${baseUrl}${route}`, { ...options, headers });
}

async function prepareDatabase() {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${qaDatabase}"`);
  created = true;
  const db = new Client({ ...dbConfig, database: qaDatabase });
  try {
    await db.connect();
    for (const file of [
      'init.sql',
      'migrations/001_add_ai_interpretation.sql',
      'migrations/002_store_rfm_calculation_rules.sql',
      'migrations/003_reliability_constraints.sql',
      'migrations/004_client_data_ownership.sql',
      'migrations/005_expand_monetary_precision.sql',
      'migrations/006_analysis_snapshots.sql',
      'migrations/007_audit_events.sql',
      'migrations/008_transaction_import_identity.sql',
      'migrations/009_import_history_and_transaction_status.sql',
      'migrations/010_rfm_transaction_rules.sql',
    ]) {
      await db.query(await readFile(path.join(databaseDir, file), 'utf8'));
      console.log(`PASS isolated DB: ${file}`);
    }
  } finally {
    await db.end();
  }
}

async function main() {
  await access(path.join(backendDir, 'dist', 'app.module.js')).catch(() => {
    throw new Error('Backend is not built; run npm run build before npm run test:e2e.');
  });
  await prepareDatabase();

  process.env.DB_DATABASE = qaDatabase;
  process.env.AI_SERVICE_URL = 'http://127.0.0.1:1';
  const [{ NestFactory }, { ValidationPipe }, { json, urlencoded }, { AppModule }, { ApiExceptionFilter }, { AuditService }] = await Promise.all([
    import('@nestjs/core'),
    import('@nestjs/common'),
    import('express'),
    import('../dist/app.module.js'),
    import('../dist/common/filters/api-exception.filter.js'),
    import('../dist/audit/audit.service.js'),
  ]);

  app = await NestFactory.create(AppModule, { bodyParser: false, logger: false });
  app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  });
  app.use(json({ limit: '100kb' }));
  app.use(urlencoded({ extended: true, limit: '100kb' }));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ApiExceptionFilter(app.get(AuditService)));
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const email1 = `qa-${randomBytes(5).toString('hex')}@example.invalid`;
  const email2 = `qa-${randomBytes(5).toString('hex')}@example.invalid`;
  const password = `Qa-${randomBytes(12).toString('hex')}!`;

  const health = await request(baseUrl, '/api/health');
  await expectStatus(health, 200, 'health endpoint reports ready API and database');
  check((await readJson(health)).components.database === 'ok', 'health endpoint confirms database connection');

  const anonymousStats = await request(baseUrl, '/api/data/stats');
  await expectStatus(anonymousStats, 401, 'protected data endpoint rejects anonymous request');

  const registration = await request(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email1, password, fullName: 'QA User One' }),
  });
  await expectStatus(registration, 201, 'registration creates the first test account');
  const cookie1 = authCookie(registration);
  check((await readJson(registration)).user.email === email1, 'registration returns a public user profile');
  const profile = await request(baseUrl, '/api/auth/profile', { cookie: cookie1 });
  await expectStatus(profile, 200, 'HttpOnly cookie authenticates profile request');

  const form = new FormData();
  form.append('file', new Blob([
    'client_id,transaction_id,transaction_date,amount,full_name\nqa-c1,qa-t1,2026-03-01,12.50,Synthetic Client\nqa-c1,qa-t2,2026-03-02,7.25,Synthetic Client',
  ], { type: 'text/csv' }), 'qa.csv');
  const previewResponse = await request(baseUrl, '/api/data/import/csv/preview', {
    method: 'POST', cookie: cookie1, body: form,
  });
  await expectStatus(previewResponse, 201, 'CSV preview validates a file before saving');
  const preview = await readJson(previewResponse);
  check(preview.clientsInFile === 1 && preview.transactionsInFile === 2 && preview.sampleRows.length === 2,
    'CSV preview returns counts and sample rows');
  check(preview.newRows === 2 && preview.duplicateRows === 0 && preview.conflictRows === 0,
    'first preview classifies both identified transactions as new');
  const statsBeforeConfirm = await request(baseUrl, '/api/data/stats', { cookie: cookie1 });
  await expectStatus(statsBeforeConfirm, 200, 'statistics are available before confirming import');
  check(Number((await readJson(statsBeforeConfirm)).totalTransactions) === 0,
    'CSV preview does not write transactions before confirmation');
  const imported = await request(baseUrl, '/api/data/import/csv', { method: 'POST', cookie: cookie1, body: form });
  await expectStatus(imported, 201, 'CSV import accepts a valid file');
  check((await readJson(imported)).transactionsImported === 2, 'CSV import stores repeated-client transactions');

  const repeatedPreviewResponse = await request(baseUrl, '/api/data/import/csv/preview', {
    method: 'POST', cookie: cookie1, body: form,
  });
  const repeatedPreview = await repeatedPreviewResponse.json();
  check(repeatedPreviewResponse.status === 201 && repeatedPreview.newRows === 0 &&
    repeatedPreview.duplicateRows === 2 && repeatedPreview.conflictRows === 0 &&
    repeatedPreview.sampleRows.every((row) => row.status === 'duplicate'),
  'repeated preview classifies the exact same file as duplicates');
  const repeatedImport = await request(baseUrl, '/api/data/import/csv', { method: 'POST', cookie: cookie1, body: form });
  const repeated = await repeatedImport.json();
  check(repeatedImport.status === 201 && repeated.transactionsImported === 0 && repeated.duplicateRows === 2,
    'repeated import skips exactly two transactions');

  const mixedForm = new FormData();
  mixedForm.append('file', new Blob([
    'client_id,transaction_id,transaction_date,amount\nqa-c1,qa-t1,2026-03-01,12.50\nqa-c1,qa-t2,2026-03-02,9.25\nqa-c1,qa-t3,2026-03-02,10.00',
  ], { type: 'text/csv' }), 'qa-mixed.csv');
  const mixedImportPreview = await request(baseUrl, '/api/data/import/csv/preview', { method: 'POST', cookie: cookie1, body: mixedForm });
  const mixed = await mixedImportPreview.json();
  check(mixedImportPreview.status === 201 && mixed.newRows === 1 && mixed.duplicateRows === 1 && mixed.conflictRows === 1 &&
    new Set(mixed.sampleRows.map((row) => row.status)).size === 3, 'mixed preview reports each row classification');
  await expectStatus(await request(baseUrl, '/api/data/import/csv', { method: 'POST', cookie: cookie1, body: mixedForm }),
    409, 'an identified conflict rejects the whole import including its new row');

  const stats = await request(baseUrl, '/api/data/stats', { cookie: cookie1 });
  await expectStatus(stats, 200, 'authenticated statistics request succeeds');
  const statsData = await readJson(stats);
  check(Number(statsData.totalClients) === 1 && Number(statsData.totalTransactions) === 2, 'statistics reflect imported records');

  const clients = await request(baseUrl, '/api/data/clients?page=1&pageSize=1&search=Synthetic', { cookie: cookie1 });
  await expectStatus(clients, 200, 'client listing supports paging and search');
  const clientPage = await readJson(clients);
  check(clientPage.total === 1 && clientPage.items.length === 1 && clientPage.totalPages === 1, 'client response includes bounded page metadata');

  const badDate = await request(baseUrl, '/api/data/transactions?dateFrom=2026-02-30', { cookie: cookie1 });
  await expectStatus(badDate, 400, 'transaction filter rejects an impossible date');

  const analysisResponse = await request(baseUrl, '/api/rfm/analyze', {
    method: 'POST',
    cookie: cookie1,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ startDate: '2026-03-01', endDate: '2026-03-02', quartilesCount: 5 }),
  });
  await expectStatus(analysisResponse, 201, 'RFM analysis runs using imported transactions');
  const analysis = await readJson(analysisResponse);
  check(analysis.clientsAnalyzed === 1 && Boolean(analysis.analysisConfigId), 'RFM analysis returns a persisted result');
  check(Number(analysis.rfmScores[0].frequencyCount) === 2 && Number(analysis.rfmScores[0].monetaryValue) === 19.75,
    'duplicate and conflicting imports leave Frequency and Monetary unchanged');

  const history = await request(baseUrl, '/api/rfm/analyses?page=1&pageSize=10', { cookie: cookie1 });
  await expectStatus(history, 200, 'analysis history endpoint returns a page');
  check((await readJson(history)).items.length === 1, 'analysis history contains the completed run');

  const secondRegistration = await request(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email2, password, fullName: 'QA User Two' }),
  });
  await expectStatus(secondRegistration, 201, 'registration creates an isolated second account');
  const cookie2 = authCookie(secondRegistration);
  const secondImportForm = new FormData();
  secondImportForm.append('file', new Blob([
    'client_id,transaction_id,transaction_date,amount,full_name\nqa-c1,qa-t1,2026-03-03,99.00,Second Account Client',
  ], { type: 'text/csv' }), 'qa-second.csv');
  const secondImport = await request(baseUrl, '/api/data/import/csv', {
    method: 'POST', cookie: cookie2, body: secondImportForm,
  });
  await expectStatus(secondImport, 201, 'second account can import the same external client and transaction IDs');
  const secondStats = await request(baseUrl, '/api/data/stats', { cookie: cookie2 });
  await expectStatus(secondStats, 200, 'second account statistics request succeeds');
  const secondStatsData = await readJson(secondStats);
  check(Number(secondStatsData.totalClients) === 1 && Number(secondStatsData.totalTransactions) === 1,
    'second account sees only its own client and transaction totals');
  const secondClients = await request(baseUrl, '/api/data/clients?search=qa-c1', { cookie: cookie2 });
  await expectStatus(secondClients, 200, 'second account can search its own client');
  const secondClientPage = await readJson(secondClients);
  check(secondClientPage.total === 1 && secondClientPage.items[0].fullName === 'Second Account Client',
    'same external ID resolves to the second account own client');
  const secondTransactions = await request(baseUrl, '/api/data/transactions?search=Second%20Account%20Client', { cookie: cookie2 });
  await expectStatus(secondTransactions, 200, 'second account can search its own transactions');
  const secondTransactionPage = await readJson(secondTransactions);
  check(secondTransactionPage.total === 1 && Number(secondTransactionPage.items[0].amount) === 99,
    'transaction search returns only the second account record');
  const hiddenFirstTransactions = await request(baseUrl, '/api/data/transactions?search=Synthetic%20Client', { cookie: cookie2 });
  await expectStatus(hiddenFirstTransactions, 200, 'second account transaction search remains scoped');
  check((await readJson(hiddenFirstTransactions)).total === 0,
    'second account cannot find the first account transaction by client name');
  const secondAnalysisResponse = await request(baseUrl, '/api/rfm/analyze', {
    method: 'POST',
    cookie: cookie2,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ startDate: '2026-03-03', endDate: '2026-03-03', quartilesCount: 5 }),
  });
  await expectStatus(secondAnalysisResponse, 201, 'second account RFM analysis uses its own dataset');
  const secondAnalysis = await readJson(secondAnalysisResponse);
  check(secondAnalysis.clientsAnalyzed === 1 && Number(secondAnalysis.rfmScores[0].monetaryValue) === 99,
    'second account RFM results exclude the first account transactions');
  const secondAnalysisClientsResponse = await request(
    baseUrl,
    `/api/rfm/results/${secondAnalysis.analysisConfigId}/clients?search=qa-c1`,
    { cookie: cookie2 },
  );
  await expectStatus(secondAnalysisClientsResponse, 200, 'second analysis client results are accessible to their owner');
  const secondAnalysisClients = await readJson(secondAnalysisClientsResponse);
  check(secondAnalysisClients.totalClients === 1 && secondAnalysisClients.scores[0].fullName === 'Second Account Client',
    'same external ID in RFM results resolves to the correct owner copy');
  const secondClientDetailResponse = await request(
    baseUrl,
    `/api/rfm/results/${secondAnalysis.analysisConfigId}/clients/${secondClientPage.items[0].id}`,
    { cookie: cookie2 },
  );
  await expectStatus(secondClientDetailResponse, 200, 'second account can open its own client detail');
  const secondClientDetail = await readJson(secondClientDetailResponse);
  check(secondClientDetail.client.fullName === 'Second Account Client' && secondClientDetail.transactionsTotal === 1,
    'client detail and transaction history are scoped to the current account');
  const firstStatsAfterSecondImport = await request(baseUrl, '/api/data/stats', { cookie: cookie1 });
  await expectStatus(firstStatsAfterSecondImport, 200, 'first account statistics remain available');
  const firstStatsData = await readJson(firstStatsAfterSecondImport);
  check(Number(firstStatsData.totalClients) === 1 && Number(firstStatsData.totalTransactions) === 2,
    'second account import does not change first account statistics');
  const foreignResult = await request(baseUrl, `/api/rfm/results/${analysis.analysisConfigId}`, { cookie: cookie2 });
  await expectStatus(foreignResult, 404, 'another account cannot retrieve the first account analysis');
  const secondHistory = await request(baseUrl, '/api/rfm/analyses', { cookie: cookie2 });
  await expectStatus(secondHistory, 200, 'second account can access its own history');
  const secondHistoryData = await readJson(secondHistory);
  check(secondHistoryData.items.length === 1 && secondHistoryData.items[0].id === secondAnalysis.analysisConfigId,
    'second account history contains only its own RFM run');

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet([
    ['client_id', 'transaction_date', 'amount', 'full_name'],
    ['qa-excel-client', '2026-03-05', 33.5, 'Excel Client'],
  ]);
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Transactions');
  const excelBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  const excelForm = new FormData();
  excelForm.append('file', new Blob([new Uint8Array(excelBuffer)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }), 'qa.xlsx');
  const excelPreviewResponse = await request(baseUrl, '/api/data/import/excel/preview', {
    method: 'POST', cookie: cookie1, body: excelForm,
  });
  await expectStatus(excelPreviewResponse, 201, 'Excel preview validates workbook before saving');
  const excelPreview = await readJson(excelPreviewResponse);
  check(excelPreview.clientsInFile === 1 && excelPreview.transactionsInFile === 1,
    'Excel preview returns parsed row counts');
  const excelImportForm = new FormData();
  excelImportForm.append('file', new Blob([new Uint8Array(excelBuffer)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }), 'qa.xlsx');
  const excelImport = await request(baseUrl, '/api/data/import/excel', {
    method: 'POST', cookie: cookie1, body: excelImportForm,
  });
  await expectStatus(excelImport, 201, 'Excel import persists the confirmed workbook');
  check((await readJson(excelImport)).transactionsImported === 1, 'Excel import stores the validated transaction');
  const firstStatsWithExcel = await request(baseUrl, '/api/data/stats', { cookie: cookie1 });
  await expectStatus(firstStatsWithExcel, 200, 'account statistics include confirmed Excel import');
  const firstStatsWithExcelData = await readJson(firstStatsWithExcel);
  check(Number(firstStatsWithExcelData.totalClients) === 2 && Number(firstStatsWithExcelData.totalTransactions) === 3,
    'confirmed Excel import updates only its owning account totals');

  const analysisPath = '/api/rfm/results/' + analysis.analysisConfigId;
  const detailPath = analysisPath + '/clients/' + clientPage.items[0].id;
  const detail = async () => {
    const response = await request(baseUrl, detailPath, { cookie: cookie1 });
    assert.equal(response.status, 200);
    return response.json();
  };
  const original = await detail();
  check(original.transactionSource === 'snapshot' && original.transactionsTotal === 2,
    'completed historical detail serves original transactions');
  const db = new Client({ ...dbConfig, database: qaDatabase });
  await db.connect();
  try {
    const clientId = clientPage.items[0].id;
    const savedResult = await (await request(baseUrl, analysisPath, { cookie: cookie1 })).json();
    const savedSegment = savedResult.segments[0];
    await db.query('DELETE FROM segments WHERE id=$1', [savedSegment.id]);
    const afterCatalogDelete = await (await request(baseUrl, analysisPath, { cookie: cookie1 })).json();
    check(afterCatalogDelete.segments[0]?.id === savedSegment.id &&
      afterCatalogDelete.segments[0]?.segmentName === savedSegment.segmentName,
    'historical segment identity and label survive catalog deletion');
    const historicalSegment = await request(baseUrl, '/api/segments/' + savedSegment.id, { cookie: cookie1 });
    check(historicalSegment.status === 200 && (await historicalSegment.json()).segmentName === savedSegment.segmentName,
      'owned segment details remain available without a live catalog row');
    await db.query("UPDATE clients SET full_name = 'Changed Profile' WHERE id = $1", [clientId]);
    await db.query("INSERT INTO transactions (client_id, transaction_date, amount) VALUES ($1,'2026-03-02',5.50)", [clientId]);
    await db.query("UPDATE transactions SET amount = 30 WHERE id = $1", [original.transactions[0].id]);
    const historical = await detail();
    check(historical.client.fullName === original.client.fullName &&
      JSON.stringify(historical.transactions) === JSON.stringify(original.transactions),
    'original client and transaction snapshots survive live mutations');
    const freshResponse = await request(baseUrl, '/api/rfm/analyze', {
      method: 'POST', cookie: cookie1, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: '2026-03-01', endDate: '2026-03-02', quartilesCount: 5 }),
    });
    await expectStatus(freshResponse, 201, 'new analysis captures changed dataset');
    const fresh = await freshResponse.json();
    const freshView = await request(baseUrl, '/api/rfm/results/' + fresh.analysisConfigId + '/clients/' + clientId, { cookie: cookie1 });
    const freshDetail = await freshView.json();
    check(freshDetail.client.fullName === 'Changed Profile' && freshDetail.transactionsTotal === 3,
      'new snapshot reflects profile and newly imported historical transaction');
    await db.query(
      "INSERT INTO transactions (client_id, transaction_date, amount) SELECT $1,'2026-03-02',-0.01 FROM generate_series(1,100)",
      [clientId],
    );
    const largeResponse = await request(baseUrl, '/api/rfm/analyze', {
      method: 'POST', cookie: cookie1, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: '2026-03-01', endDate: '2026-03-02', quartilesCount: 5 }),
    });
    await expectStatus(largeResponse, 201, 'analysis captures more transactions than the historical detail limit');
    const large = await largeResponse.json();
    const largeView = await request(baseUrl, '/api/rfm/results/' + large.analysisConfigId + '/clients/' + clientId, { cookie: cookie1 });
    const largeDetail = await largeView.json();
    check(largeDetail.transactionsTotal === 103 && largeDetail.transactions.length === 100 &&
      largeDetail.transactionsTruncated && largeDetail.transactions.every((row, i, rows) =>
        i === 0 || row.transactionDate < rows[i - 1].transactionDate ||
        (row.transactionDate === rows[i - 1].transactionDate && row.id < rows[i - 1].id)),
    'snapshot reports exact count and applies deterministic detail limit');
    if (process.env.RFM_E2E_BOUNDARY === '1') {
      await db.query(
        "INSERT INTO transactions (client_id, transaction_date, amount) SELECT $1,'2026-04-01',99999999.99 FROM generate_series(1,100000)",
        [clientId],
      );
      const runBoundary = () => request(baseUrl, '/api/rfm/analyze', {
        method: 'POST', cookie: cookie1, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ startDate: '2026-04-01', endDate: '2026-04-01', quartilesCount: 5 }),
      });
      const boundary = await runBoundary();
      await expectStatus(boundary, 201, 'analysis accepts exactly 100000 transactions');
      const boundaryId = (await boundary.json()).analysisConfigId;
      const counts = await db.query(`
        SELECT score.monetary_value, score.frequency_count, count(snap.source_transaction_id)::int AS captured
        FROM rfm_scores score JOIN analysis_transaction_snapshots snap ON snap.rfm_score_id=score.id
        WHERE score.analysis_config_id=$1 GROUP BY score.id
      `, [boundaryId]);
      check(counts.rows[0].monetary_value === '9999999999000.00' &&
        counts.rows[0].frequency_count === 100000 && counts.rows[0].captured === 100000,
      'large snapshot preserves every transaction and exact maximum Monetary');
      await db.query("INSERT INTO transactions (client_id, transaction_date, amount) VALUES ($1,'2026-04-01',0.01)", [clientId]);
      await expectStatus(await runBoundary(), 400, 'analysis rejects 100001 selected transactions');
    }
    const exportResponse = await request(baseUrl, analysisPath + '/export?format=json', { cookie: cookie1 });
    await expectStatus(exportResponse, 200, 'server generates historical JSON');
    const exported = await exportResponse.json();
    check(exported.analysis.snapshotStatus === 'complete' && exported.clients[0].fullName === 'Synthetic Client',
      'server export uses captured snapshot profile');
    const csvResponse = await request(baseUrl, analysisPath + '/export?format=csv', { cookie: cookie1 });
    check(csvResponse.status === 200 && (await csvResponse.text()).includes('Synthetic Client'),
      'server generates historical CSV from captured profile');
    await expectStatus(await request(baseUrl, analysisPath + '/export?format=csv', { cookie: cookie2 }),
      404, 'another account cannot export the snapshot');
    await expectStatus(await request(baseUrl, '/api/users/admin/audit-events', { cookie: cookie2 }),
      403, 'ordinary users cannot access the audit log');
    const events = await db.query('SELECT event_type, outcome, metadata::text FROM audit_events');
    check(events.rows.filter((event) => event.event_type === 'RFM_EXPORT_GENERATED' && event.outcome === 'success').length === 2,
      'server logs each successful export once');
    const exportId = exportResponse.headers.get('x-request-id');
    const correlated = await db.query('SELECT event_type FROM audit_events WHERE request_id=$1', [exportId]);
    check(correlated.rows.some((event) => event.event_type === 'RFM_EXPORT_REQUEST') &&
      correlated.rows.some((event) => event.event_type === 'RFM_EXPORT_GENERATED'),
    'export intent and generation share the HTTP request ID');
    const serialized = JSON.stringify(events.rows);
    check(![email1, email2, password, 'Synthetic Client', 'qa.csv'].some((value) => serialized.includes(value)),
      'audit event metadata excludes test PII, password, and filename');
    const mixedCase = await request(baseUrl, detailPath.toUpperCase(), { cookie: cookie1 });
    await expectStatus(mixedCase, 200, 'case-insensitive historical detail resolves normally');
    const mixedEvents = await db.query(
      "SELECT count(*)::int AS total FROM audit_events WHERE request_id=$1 AND event_type='RFM_CLIENT_READ'",
      [mixedCase.headers.get('x-request-id')],
    );
    check(mixedEvents.rows[0].total === 1, 'case-insensitive route does not bypass read audit');
    const before = await db.query('SELECT count(*)::int AS total FROM analysis_configs');
    await db.query(`
      CREATE FUNCTION qa_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.event_type = 'RFM_ANALYZE' AND NEW.outcome = 'success' THEN
          RAISE EXCEPTION 'synthetic audit write failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER qa_reject_audit BEFORE INSERT ON audit_events
        FOR EACH ROW EXECUTE FUNCTION qa_reject_audit();
    `);
    const rejected = await request(baseUrl, '/api/rfm/analyze', {
      method: 'POST', cookie: cookie1, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: '2026-03-01', endDate: '2026-03-02', quartilesCount: 5 }),
    });
    check(rejected.status >= 500, 'failed mandatory audit does not report a successful RFM mutation');
    const after = await db.query('SELECT count(*)::int AS total FROM analysis_configs');
    check(before.rows[0].total === after.rows[0].total, 'mandatory audit failure rolls back RFM configuration');
    await db.query('DROP TRIGGER qa_reject_audit ON audit_events');
    await db.query(
      "UPDATE analysis_configs SET snapshot_status='legacy', snapshot_captured_at=NULL WHERE id=$1",
      [fresh.analysisConfigId],
    );
    const legacy = await request(baseUrl, '/api/rfm/results/' + fresh.analysisConfigId + '/clients/' + clientId, { cookie: cookie1 });
    const legacyDetail = await legacy.json();
    check(legacy.status === 200 && legacyDetail.transactionSource === 'unavailable' &&
      legacyDetail.transactionsTotal === null && legacyDetail.transactions.length === 0,
    'legacy detail preserves scores without substituting current transactions');

    await db.query("UPDATE users SET role='admin' WHERE email=$1", [email2]);
    const adminLogin = await request(baseUrl, '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email2, password }),
    });
    await expectStatus(adminLogin, 201, 'active administrator can log in');
    const adminCookie = authCookie(adminLogin);
    const auditPath = '/api/users/admin/audit-events?pageSize=1&eventType=RFM_EXPORT_GENERATED';
    const auditResponse = await request(baseUrl, auditPath, { cookie: adminCookie });
    await expectStatus(auditResponse, 200, 'active administrator can read bounded audit results');
    const auditPage = await auditResponse.json();
    check(auditPage.items.length === 1 && auditPage.items[0].eventType === 'RFM_EXPORT_GENERATED' &&
      typeof auditPage.nextCursor === 'string', 'audit filters and cursor return expected event');
    const nextAuditResponse = await request(baseUrl, auditPath + '&cursor=' + encodeURIComponent(auditPage.nextCursor), { cookie: adminCookie });
    const nextAuditPage = await nextAuditResponse.json();
    check(nextAuditResponse.status === 200 && nextAuditPage.items.length === 1 &&
      nextAuditPage.items[0].id !== auditPage.items[0].id, 'audit cursor lists the remaining event without duplicates');

    const makeComparisonRun = async (date, quartilesCount, rows) => {
      const file = new FormData();
      file.append('file', new Blob(['client_id,transaction_date,amount,full_name\n' +
        rows.map(([client, amount]) => [client, date, amount, client].join(',')).join('\n')]), 'comparison.csv');
      const importedComparison = await request(baseUrl, '/api/data/import/csv', { method: 'POST', cookie: cookie1, body: file });
      assert.equal(importedComparison.status, 201);
      const analyzed = await request(baseUrl, '/api/rfm/analyze', {
        method: 'POST', cookie: cookie1, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ startDate: date, endDate: date, quartilesCount }),
      });
      assert.equal(analyzed.status, 201);
      return (await analyzed.json()).analysisConfigId;
    };
    const common = [['Compare One', '10.00'], ['Compare Two', '10.00']];
    const from = await makeComparisonRun('2026-07-01', 3, [...common, ['Compare Removed', '100.00']]);
    const to = await makeComparisonRun('2026-07-02', 5, [...common, ['Compare Added', '2.00']]);
    await db.query("UPDATE clients SET full_name='Modified live profile' WHERE client_external_id='Compare One'");
    const pair = new URLSearchParams({ fromId: String(from), toId: String(to) });
    const comparePath = '/api/rfm/compare?' + pair;
    const comparisonResponse = await request(baseUrl, comparePath, { cookie: cookie1 });
    await expectStatus(comparisonResponse, 200, 'owner can compare two saved analyses');
    const comparison = await comparisonResponse.json();
    check(comparison.quartilesDiffer && comparison.from.quartilesCount === 3 && comparison.to.quartilesCount === 5,
      'comparison indicates incompatible quantile counts');
    const moved = comparison.transitions.find((item) => item.count === 2);
    check(moved && moved.fromPattern !== moved.toPattern && moved.fromName && moved.toName &&
      comparison.transitions.some((item) => item.fromPattern === null && item.count === 1) &&
      comparison.transitions.some((item) => item.toPattern === null && item.count === 1),
    'comparison separates moved, added and removed customers');
    const transition = new URLSearchParams(pair);
    transition.set('fromPattern', moved.fromPattern);
    transition.set('toPattern', moved.toPattern);
    const clientsPath = '/api/rfm/compare/clients?' + transition;
    const comparedResponse = await request(baseUrl, clientsPath, { cookie: cookie1 });
    await expectStatus(comparedResponse, 200, 'owner can read customers for the selected transition');
    const compared = await comparedResponse.json();
    check(compared.total === 2 && compared.items.map((item) => item.fullName).sort().join(',') === 'Compare One,Compare Two',
      'transition results use captured profiles despite later profile changes');
    const comparedAudit = await db.query(
      "SELECT 1 FROM audit_events WHERE request_id=$1 AND event_type='RFM_RESULT_READ' AND outcome='success'",
      [comparedResponse.headers.get('x-request-id')],
    );
    check(comparedAudit.rowCount === 1, 'comparison customer disclosure is audited');
    const added = comparison.transitions.find((item) => item.fromPattern === null);
    const addedQuery = new URLSearchParams(pair);
    addedQuery.set('toPattern', added.toPattern);
    const addedResponse = await request(baseUrl, '/api/rfm/compare/clients?' + addedQuery, { cookie: cookie1 });
    const addedClients = await addedResponse.json();
    check(addedResponse.status === 200 && addedClients.total === 1 && addedClients.items[0].fullName === 'Compare Added',
      'the added transition returns only newly included customers');
    const sameScale = await request(baseUrl, '/api/rfm/compare?fromId=' + analysis.analysisConfigId +
      '&toId=' + fresh.analysisConfigId, { cookie: cookie1 });
    const sameScaleData = await sameScale.json();
    check(sameScale.status === 200 && !sameScaleData.quartilesDiffer && sameScaleData.to.snapshotStatus === 'legacy',
      'saved legacy scores can be compared without a quantile warning when the scales match');
    await expectStatus(await request(baseUrl, comparePath, { cookie: cookie2 }), 404, 'foreign comparison returns 404');
    await expectStatus(await request(baseUrl, clientsPath, { cookie: cookie2 }), 404, 'foreign transition detail returns 404');
    await expectStatus(await request(baseUrl, '/api/rfm/compare?fromId=' + from + '&toId=' + from, { cookie: cookie1 }),
      400, 'comparison rejects selecting the same analysis twice');

    const removal = await request(baseUrl, '/api/users/admin/accounts/' + (await db.query('SELECT id FROM users WHERE email=$1', [email1])).rows[0].id, {
      method: 'DELETE', cookie: adminCookie,
    });
    check(removal.ok, 'administrator can delete snapshot owner');
    const deleted = await db.query('SELECT count(*)::int AS total FROM analysis_configs WHERE id=$1', [analysis.analysisConfigId]);
    check(deleted.rows[0].total === 0 && (await db.query("SELECT 1 FROM audit_events WHERE event_type='ACCOUNT_DELETE'")).rowCount === 1,
      'owner data is removed and deletion audit event is retained');
    await db.query("INSERT INTO audit_events (occurred_at,event_type,outcome) VALUES (now() - interval '181 days','APP_STARTED','success')");
    const purge = await db.query('SELECT purge_expired_audit_events(1) AS removed');
    check(purge.rows[0].removed === 1 &&
      (await db.query("SELECT 1 FROM audit_events WHERE event_type='AUDIT_RETENTION_PURGE' AND metadata->>'rows'='1'")).rowCount === 1,
    'retention removes expired events and records the bounded purge');
    const wrongLogin = await request(baseUrl, '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email2, password: 'wrong-password-canary' }),
    });
    await expectStatus(wrongLogin, 401, 'invalid credentials are rejected');
    const loginEvents = await db.query(
      "SELECT outcome, actor_user_id, metadata FROM audit_events WHERE request_id=$1 AND event_type='AUTH_LOGIN'",
      [wrongLogin.headers.get('x-request-id')],
    );
    check(loginEvents.rows.length === 1 && loginEvents.rows[0].outcome === 'rejected' &&
      loginEvents.rows[0].actor_user_id === null && Object.keys(loginEvents.rows[0].metadata).length === 0,
    'rejected login is audited without credentials or unverified actor');
    await db.query('UPDATE users SET is_active=false WHERE email=$1', [email2]);
    const disabledAudit = await request(baseUrl, '/api/users/admin/audit-events', { cookie: adminCookie });
    check([401, 403].includes(disabledAudit.status), 'disabled administrator loses access despite an existing JWT');
    await db.query('UPDATE users SET is_active=true WHERE email=$1', [email2]);
    const concurrentForm = new FormData();
    concurrentForm.append('file', new Blob([
      'client_id,transaction_id,transaction_date,amount\nqa-c1,qa-concurrent,2026-03-20,13.50',
    ], { type: 'text/csv' }), 'qa-concurrent.csv');
    const importConcurrently = () => request(baseUrl, '/api/data/import/csv', {
      method: 'POST', cookie: cookie2, body: concurrentForm,
    });
    const concurrent = await Promise.all([importConcurrently(), importConcurrently()]);
    check(concurrent.every((response) => response.status === 201),
      'simultaneous uploads of an identified transaction both complete');
    const outcomes = await Promise.all(concurrent.map((response) => response.json()));
    check(outcomes.reduce((total, result) => total + result.transactionsImported, 0) === 1 &&
      outcomes.reduce((total, result) => total + result.duplicateRows, 0) === 1,
    'simultaneous uploads store one transaction and skip one duplicate');

    const policyFile = new FormData();
    policyFile.append('file', new Blob([
      'client_id,transaction_id,transaction_date,amount,transaction_status\n' +
      'policy-client,policy-1,2026-09-01,100.00,sale\n' +
      'policy-client,policy-2,2026-09-02,25.00,refund\n' +
      'policy-client,policy-3,2026-09-03,40.00,cancelled\n' +
      'refund-only,policy-4,2026-09-03,5.00,refund',
    ]), 'policy.csv');
    const importPolicyFile = () => request(baseUrl, '/api/data/import/csv', {
      method: 'POST', cookie: cookie2, body: policyFile,
    });
    const firstPolicyImport = await importPolicyFile();
    await expectStatus(firstPolicyImport, 201, 'CSV imports sales, refunds and cancelled purchases');
    const policyBatch = await firstPolicyImport.json();
    check(policyBatch.transactionsImported === 4 && Number.isInteger(policyBatch.importBatchId),
      'identified transactions are stored under a confirmed import batch');
    const secondPolicyImport = await importPolicyFile();
    await expectStatus(secondPolicyImport, 201, 'identical status-aware import is accepted again');
    check((await secondPolicyImport.json()).duplicateRows === 4, 'identical statuses and normalized amounts deduplicate');
    const statusConflict = new FormData();
    statusConflict.append('file', new Blob([
      'client_id,transaction_id,transaction_date,amount,transaction_status\n' +
      'policy-client,policy-1,2026-09-01,100.00,cancelled',
    ]), 'policy-conflict.csv');
    await expectStatus(await request(baseUrl, '/api/data/import/csv', {
      method: 'POST', cookie: cookie2, body: statusConflict,
    }), 409, 'changing status on an existing transaction ID is a conflict');
    const invalidStatus = new FormData();
    invalidStatus.append('file', new Blob([
      'client_id,transaction_date,amount,transaction_status\npolicy-client,2026-09-01,100.00,unknown',
    ]), 'policy-invalid.csv');
    await expectStatus(await request(baseUrl, '/api/data/import/csv', {
      method: 'POST', cookie: cookie2, body: invalidStatus,
    }), 400, 'unknown transaction status is rejected');

    const batchesResponse = await request(baseUrl, '/api/data/import/history?page=1&pageSize=10', { cookie: cookie2 });
    await expectStatus(batchesResponse, 200, 'account can read its import history');
    const batches = await batchesResponse.json();
    const originalBatch = batches.items.find((batch) => batch.id === policyBatch.importBatchId);
    check(originalBatch?.status === 'success' && originalBatch.transactionsImported === 4 &&
      originalBatch.rowsInFile === 4 && Boolean(originalBatch.createdAt),
    'import history preserves timestamp, outcome and original row counts');
    check(batches.items.some((batch) => batch.status === 'success' && batch.duplicateRows === 4 &&
      batch.transactionsImported === 0) &&
      batches.items.some((batch) => batch.status === 'rejected' && batch.conflictRows === 1),
    'import history distinguishes repeated files from rejected conflicts');

    const policyRunResponse = await request(baseUrl, '/api/rfm/analyze', {
      method: 'POST', cookie: cookie2, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: '2026-09-01', endDate: '2026-09-03', quartilesCount: 5 }),
    });
    await expectStatus(policyRunResponse, 201, 'RFM analysis accepts the period with status-aware purchases');
    const policyRun = await policyRunResponse.json();
    const policyScore = policyRun.rfmScores[0];
    check(policyRun.analysisConfig.transactionRulesVersion === 'transaction-status-v1' &&
      policyRun.clientsAnalyzed === 1 && policyScore.recencyDays === 2 &&
      policyScore.frequencyCount === 1 && Number(policyScore.monetaryValue) === 75,
    'only a sale contributes to Recency and Frequency, the refund reduces Monetary, and the cancellation is excluded');
    const policyDetailResponse = await request(baseUrl,
      '/api/rfm/results/' + policyRun.analysisConfigId + '/clients/' + policyScore.clientId, { cookie: cookie2 });
    const policyDetail = await policyDetailResponse.json();
    check(policyDetailResponse.status === 200 && policyDetail.transactionsTotal === 2 &&
      policyDetail.transactions.every((purchase) => purchase.importBatchId === policyBatch.importBatchId) &&
      policyDetail.transactions.some((purchase) => purchase.transactionStatus === 'refund' && Number(purchase.amount) === -25),
    'historical detail preserves the refund status and import batch provenance');
  } finally {
    await db.end();
  }

  const logout = await request(baseUrl, '/api/auth/logout', { method: 'POST', cookie: cookie2 });
  await expectStatus(logout, 204, 'logout clears the session cookie');
  const clearedCookie = logout.headers.get('set-cookie') || '';
  check(/^rfm_access_token=;/i.test(clearedCookie) && /Max-Age=0|Expires=/i.test(clearedCookie), 'logout expires the browser cookie');
  const logoutDb = new Client({ ...dbConfig, database: qaDatabase });
  await logoutDb.connect();
  try {
    const logoutEvents = await logoutDb.query(
      "SELECT actor_user_id FROM audit_events WHERE request_id=$1 AND event_type='AUTH_LOGOUT'",
      [logout.headers.get('x-request-id')],
    );
    check(logoutEvents.rows.length === 1 && logoutEvents.rows[0].actor_user_id !== null,
      'logout records the verified actor while clearing the cookie');
  } finally {
    await logoutDb.end();
  }
  const loggedOutProfile = await request(baseUrl, '/api/auth/profile');
  await expectStatus(loggedOutProfile, 401, 'cleared session cannot access protected profile');

  console.log(`PASS ${testCount} HTTP integration checks`);
}

try {
  await main();
} catch (error) {
  console.error(`FAIL isolated API E2E check: ${error?.message || 'Unknown error'}`);
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
  if (created) {
    try {
      await admin.query(`DROP DATABASE "${qaDatabase}"`);
      console.log('PASS temporary E2E database removed');
    } catch (error) {
      console.error(`CLEANUP REQUIRED: temporary database ${qaDatabase}; drop it manually. SQLSTATE=${error?.code || 'unknown'}`);
      process.exitCode = 1;
    }
  }
  await admin.end().catch(() => {});
}
