import 'dotenv/config';
import pg from 'pg';

const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
if (!email) {
  throw new Error('Set ADMIN_EMAIL to an existing account before promoting it.');
}

const client = new pg.Client({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USERNAME || 'postgres',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE || 'rfm_analysis',
});

try {
  await client.connect();
  const result = await client.query(
    `UPDATE users
       SET role = 'admin', updated_at = CURRENT_TIMESTAMP
     WHERE LOWER(email) = $1
     RETURNING id, email`,
    [email],
  );
  if (result.rowCount !== 1) {
    throw new Error(`No account found for ADMIN_EMAIL=${email}. Register that account first.`);
  }
  console.log(`Administrator role granted to ${result.rows[0].email} (id ${result.rows[0].id}).`);
} finally {
  await client.end();
}
