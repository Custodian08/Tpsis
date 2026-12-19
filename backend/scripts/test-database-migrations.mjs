import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;
const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const databaseDir = path.join(backendDir, 'database');
const config = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USERNAME || 'postgres',
  password: process.env.DB_PASSWORD,
  connectionTimeoutMillis: 5000,
};
const adminDatabase = process.env.DB_MAINTENANCE_DATABASE || 'postgres';
const qaDatabase = `rfm_qa_${Date.now()}_${randomBytes(4).toString('hex')}`;
const admin = new Client({ ...config, database: adminDatabase });
let databaseCreated = false;

function assertDatabaseError(callback, expectedCode, description) {
  return callback().then(
    () => { throw new Error(`${description}: the database accepted an invalid row`); },
    error => {
      if (error.code !== expectedCode) {
        throw new Error(`${description}: expected SQLSTATE ${expectedCode}, received ${error.code || error.name}`);
      }
    },
  );
}

async function assertMonetaryPrecision(db, aggregatePrecision) {
  const { rows } = await db.query(`
    SELECT table_name, column_name, numeric_precision, numeric_scale
    FROM information_schema.columns
    WHERE table_schema = 'public' AND (
      (table_name = 'transactions' AND column_name = 'amount') OR
      (table_name = 'rfm_scores' AND column_name = 'monetary_value') OR
      (table_name = 'segments' AND column_name = 'avg_monetary')
    )
  `);
  const expected = new Map([
    ['transactions.amount', 10],
    ['rfm_scores.monetary_value', aggregatePrecision],
    ['segments.avg_monetary', aggregatePrecision],
  ]);
  if (rows.length !== expected.size || rows.some(row =>
    Number(row.numeric_precision) !== expected.get(`${row.table_name}.${row.column_name}`) ||
    Number(row.numeric_scale) !== 2
  )) {
    throw new Error('transaction/aggregate monetary precision does not match expected schema');
  }
}

async function main() {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${qaDatabase}"`);
  databaseCreated = true;
  const db = new Client({ ...config, database: qaDatabase });

  try {
    await db.connect();
    for (const file of [
      'init.sql',
      'migrations/001_add_ai_interpretation.sql',
      'migrations/002_store_rfm_calculation_rules.sql',
      'migrations/003_reliability_constraints.sql',
      'migrations/003_reliability_constraints.sql',
    ]) {
      await db.query(await readFile(path.join(databaseDir, file), 'utf8'));
      console.log(`PASS ${file}`);
    }

    await assertMonetaryPrecision(db, 15);
    console.log('PASS fresh schema supports widened aggregate monetary precision');
    // Reproduce the pre-005 aggregate schema in this empty temporary database
    // so the migration also exercises an actual upgrade, not merely a rerun.
    await db.query(`ALTER TABLE rfm_scores ALTER COLUMN monetary_value TYPE NUMERIC(10, 2);
                    ALTER TABLE segments ALTER COLUMN avg_monetary TYPE NUMERIC(10, 2);`);
    await assertMonetaryPrecision(db, 10);

    const user = await db.query(
      "INSERT INTO users (email, password, full_name) VALUES ('qa@example.invalid', 'test-hash', 'QA User') RETURNING id",
    );
    const client = await db.query(
      "INSERT INTO clients (client_external_id, full_name) VALUES ('qa-client-1', 'Synthetic Client') RETURNING id",
    );
    await db.query(
      "INSERT INTO transactions (client_id, transaction_date, amount, items_count) VALUES ($1, '2026-01-01', 10.00, 1)",
      [client.rows[0].id],
    );
    const configRow = await db.query(
      `INSERT INTO analysis_configs (user_id, config_name, analysis_period, period_start, period_end, reference_date, quartiles_count)
       VALUES ($1, 'QA analysis', 1, '2026-01-01', '2026-01-01', '2026-01-01', 5) RETURNING id`,
      [user.rows[0].id],
    );
    const scoreValues = [client.rows[0].id, configRow.rows[0].id];
    await db.query(
      `INSERT INTO rfm_scores (client_id, analysis_config_id, recency_days, frequency_count, monetary_value, r_score, f_score, m_score, rfm_segment)
       VALUES ($1, $2, 0, 1, 10.00, 5, 5, 5, '555')`,
      scoreValues,
    );
    await db.query(await readFile(path.join(databaseDir, 'migrations/004_client_data_ownership.sql'), 'utf8'));
    console.log('PASS migrations/004_client_data_ownership.sql');
    const assignedOwner = await db.query('SELECT owner_user_id FROM clients WHERE id = $1', [client.rows[0].id]);
    if (Number(assignedOwner.rows[0].owner_user_id) !== Number(user.rows[0].id)) {
      throw new Error('ownership migration did not assign legacy data on a single-user database');
    }
    console.log('PASS single-account legacy data receives its owner');
    const singleTransactionCount = await db.query(
      'SELECT COUNT(*)::int AS n FROM transactions WHERE client_id = $1', [client.rows[0].id],
    );
    if (singleTransactionCount.rows[0].n !== 1) throw new Error('single-account migration changed transaction rows');

    const secondUser = await db.query(
      "INSERT INTO users (email, password, full_name) VALUES ('qa2@example.invalid', 'test-hash', 'QA User Two') RETURNING id",
    );
    const legacyClient = await db.query(
      "INSERT INTO clients (client_external_id, full_name) VALUES ('legacy-multi', 'Legacy Shared Client') RETURNING id",
    );
    await db.query(
      "INSERT INTO transactions (client_id, transaction_date, amount, items_count) VALUES ($1, '2026-02-01', 15.00, 2)",
      [legacyClient.rows[0].id],
    );
    const secondConfig = await db.query(
      `INSERT INTO analysis_configs (user_id, config_name, analysis_period, period_start, period_end, reference_date, quartiles_count)
       VALUES ($1, 'QA second analysis', 1, '2026-02-01', '2026-02-01', '2026-02-01', 5) RETURNING id`,
      [secondUser.rows[0].id],
    );
    await db.query(
      `INSERT INTO rfm_scores (client_id, analysis_config_id, recency_days, frequency_count, monetary_value, r_score, f_score, m_score, rfm_segment)
       VALUES ($1, $2, 0, 1, 15.00, 5, 5, 5, '555')`,
      [legacyClient.rows[0].id, secondConfig.rows[0].id],
    );
    await db.query(await readFile(path.join(databaseDir, 'migrations/004_client_data_ownership.sql'), 'utf8'));
    const copies = await db.query(
      'SELECT id, owner_user_id FROM clients WHERE client_external_id = $1 ORDER BY owner_user_id', ['legacy-multi'],
    );
    if (copies.rowCount !== 2 || new Set(copies.rows.map(row => Number(row.owner_user_id))).size !== 2) {
      throw new Error('multi-account migration did not copy the legacy client to each account');
    }
    const copyTransactions = await db.query(
      `SELECT COUNT(*)::int AS n FROM transactions transaction
       JOIN clients client ON client.id = transaction.client_id
       WHERE client.client_external_id = 'legacy-multi'`,
    );
    if (copyTransactions.rows[0].n !== 2) throw new Error('migration did not copy legacy transactions per account');
    const reboundScore = await db.query(
      `SELECT client.owner_user_id FROM rfm_scores score
       JOIN clients client ON client.id = score.client_id WHERE score.analysis_config_id = $1`,
      [secondConfig.rows[0].id],
    );
    if (Number(reboundScore.rows[0].owner_user_id) !== Number(secondUser.rows[0].id)) {
      throw new Error('historical analysis score was not rebound to its account copy');
    }
    await db.query(await readFile(path.join(databaseDir, 'migrations/004_client_data_ownership.sql'), 'utf8'));
    const copiesAfterRerun = await db.query(
      "SELECT COUNT(*)::int AS n FROM clients WHERE client_external_id = 'legacy-multi'",
    );
    if (copiesAfterRerun.rows[0].n !== 2) throw new Error('migration rerun created duplicate legacy copies');
    console.log('PASS multi-account migration copies clients, transactions, and preserves analysis ownership');
    console.log('PASS migration 004 rerun is idempotent');
    await assertDatabaseError(
      () => db.query(
        "INSERT INTO clients (client_external_id, owner_user_id, full_name) VALUES ('legacy-multi', $1, 'Duplicate')",
        [secondUser.rows[0].id],
      ),
      '23505',
      'same external client ID is unique within an account',
    );
    console.log('PASS external client ID can repeat across accounts only');

    const legacySegment = await db.query(
      "INSERT INTO segments (segment_name, rfm_pattern, avg_monetary) VALUES ('QA legacy group', '555', 10.25) RETURNING id",
    );
    const segmentId = legacySegment.rows[0].id;
    const migration005 = await readFile(path.join(databaseDir, 'migrations/005_expand_monetary_precision.sql'), 'utf8');
    await db.query(migration005);
    await assertMonetaryPrecision(db, 15);

    const oldScore = await db.query(
      'SELECT monetary_value FROM rfm_scores WHERE client_id = $1 AND analysis_config_id = $2', scoreValues,
    );
    const oldSegment = await db.query('SELECT avg_monetary FROM segments WHERE id = $1', [segmentId]);
    if (oldScore.rows[0].monetary_value !== '10.00' || oldSegment.rows[0].avg_monetary !== '10.25') {
      throw new Error('migration 005 did not preserve existing monetary values');
    }
    console.log('PASS migration 005 preserves existing monetary values');

    const supportedAggregate = '9999999999000.00'; // 100,000 * 99,999,999.99
    await db.query(
      'UPDATE rfm_scores SET monetary_value = $3 WHERE client_id = $1 AND analysis_config_id = $2',
      [...scoreValues, supportedAggregate],
    );
    await db.query('UPDATE segments SET avg_monetary = $2 WHERE id = $1', [segmentId, `-${supportedAggregate}`]);
    await db.query(migration005);
    await assertMonetaryPrecision(db, 15);
    const widenedScore = await db.query(
      'SELECT monetary_value FROM rfm_scores WHERE client_id = $1 AND analysis_config_id = $2', scoreValues,
    );
    const widenedSegment = await db.query('SELECT avg_monetary FROM segments WHERE id = $1', [segmentId]);
    if (widenedScore.rows[0].monetary_value !== supportedAggregate ||
        widenedSegment.rows[0].avg_monetary !== `-${supportedAggregate}`) {
      throw new Error('migration 005 lost large signed monetary values on rerun');
    }
    console.log('PASS migration 005 rerun preserves widened signed monetary values');

    await assertDatabaseError(
      () => db.query("INSERT INTO transactions (client_id, transaction_date, amount) VALUES ($1, '2026-01-01', 100000000.00)", [client.rows[0].id]),
      '22003',
      'individual transaction monetary precision remains unchanged',
    );
    console.log('PASS individual transaction monetary range remains unchanged');

    await assertDatabaseError(
      () => db.query("INSERT INTO transactions (client_id, transaction_date, amount, items_count) VALUES ($1, '2026-01-01', 10.00, 0)", [client.rows[0].id]),
      '23514',
      'positive transaction item count',
    );
    await assertDatabaseError(
      () => db.query(
        `INSERT INTO rfm_scores (client_id, analysis_config_id, recency_days, frequency_count, monetary_value, r_score, f_score, m_score, rfm_segment)
         VALUES ($1, $2, 0, 1, 10.00, 5, 5, 5, '555')`,
        scoreValues,
      ),
      '23505',
      'one client score per analysis',
    );
    await assertDatabaseError(
      () => db.query(
        `INSERT INTO rfm_scores (client_id, analysis_config_id, recency_days, frequency_count, monetary_value, r_score, f_score, m_score, rfm_segment)
         VALUES ($1, $2, 0, 1, 10.00, 5, 5, 5, '555')`,
        [client.rows[0].id, configRow.rows[0].id + 10000],
      ),
      '23503',
      'RFM score foreign key enforcement',
    );
    console.log('PASS migration constraints reject invalid rows');

    const migration006 = await readFile(path.join(databaseDir, 'migrations/006_analysis_snapshots.sql'), 'utf8');
    await db.query(migration006);
    await db.query(migration006);
    const legacy = await db.query(
      'SELECT snapshot_status, snapshot_captured_at FROM analysis_configs WHERE id=$1',
      [configRow.rows[0].id],
    );
    if (legacy.rows[0].snapshot_status !== 'legacy' || legacy.rows[0].snapshot_captured_at !== null) {
      throw new Error('006 inferred a snapshot for a pre-existing analysis');
    }
    console.log('PASS 006 rerun preserves legacy status without backfill');
    const migration007 = await readFile(path.join(databaseDir, 'migrations/007_audit_events.sql'), 'utf8');
    await db.query(migration007);
    await db.query(migration007);
    const runtimeRole = qaDatabase + '_runtime';
    const maintenanceRole = qaDatabase + '_maintenance';
    await db.query('BEGIN');
    try {
      // Roles and grants exist only in this test transaction and are rolled back.
      await db.query(`
        CREATE ROLE "${runtimeRole}" NOLOGIN;
        CREATE ROLE "${maintenanceRole}" NOLOGIN;
        GRANT SELECT, INSERT ON public.audit_events TO "${runtimeRole}";
        GRANT USAGE ON SEQUENCE public.audit_events_id_seq TO "${runtimeRole}";
        GRANT EXECUTE ON FUNCTION public.purge_expired_audit_events(integer) TO "${maintenanceRole}";
        INSERT INTO audit_events (occurred_at,event_type,outcome)
          VALUES (now() - interval '181 days','APP_STARTED','success');
        SET LOCAL ROLE "${runtimeRole}";
        INSERT INTO audit_events (event_type,outcome) VALUES ('APP_STARTED','success');
      `);
      async function expectDenied(sql) {
        await db.query('SAVEPOINT qa_denied');
        try {
          await assertDatabaseError(() => db.query(sql), '42501', 'audit privilege restriction');
        } finally {
          await db.query('ROLLBACK TO SAVEPOINT qa_denied');
          await db.query('RELEASE SAVEPOINT qa_denied');
        }
      }
      await expectDenied("UPDATE audit_events SET outcome='failure'");
      await expectDenied('DELETE FROM audit_events');
      await expectDenied('TRUNCATE audit_events');
      await expectDenied('SELECT public.purge_expired_audit_events(1)');
      await db.query(`SET LOCAL ROLE "${maintenanceRole}"`);
      await expectDenied('DELETE FROM audit_events');
      const purge = await db.query('SELECT public.purge_expired_audit_events(1) AS removed');
      if (purge.rows[0].removed !== 1) throw new Error('maintenance role could not remove expired audit row');
      console.log('PASS audit runtime is append-only and maintenance can only run the bounded purge');
    } finally {
      await db.query('ROLLBACK');
    }
  } finally {
    await db.end();
  }
}

try {
  await main();
} catch (error) {
  const code = error?.code ? ` SQLSTATE=${error.code}` : '';
  console.error(`FAIL isolated migration check.${code} ${error?.message || 'Unknown error'}`);
  process.exitCode = 1;
} finally {
  if (databaseCreated) {
    try {
      await admin.query(`DROP DATABASE "${qaDatabase}"`);
      console.log('PASS temporary QA database removed');
    } catch (error) {
      console.error(`CLEANUP REQUIRED: temporary database ${qaDatabase}; drop it manually. SQLSTATE=${error?.code || 'unknown'}`);
      process.exitCode = 1;
    }
  }
  await admin.end().catch(() => {});
}
