// Applies pending db/migrations/*.sql in order, tracked in schema_migrations
// (same bookkeeping as db/apply.sh, but needs only Node and DATABASE_URL, so
// it runs inside the production container before the API starts).
// Several containers starting at once are safe: a session advisory lock
// lets one migrate while the others wait.
//
// Policy: migrations are expand-only (add tables, columns, enum values).
// A release never drops or renames what the previous release still uses,
// because old and new containers run side by side during a rolling deploy.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const LOCK = 7_280_413; // any constant shared by every instance
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
// TLS comes from the URL (?sslmode=verify-full on RDS, with NODE_EXTRA_CA_CERTS).
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query('SELECT pg_advisory_lock($1)', [LOCK]);
  await client.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
  );
  // databases created before tracking existed already have 0001
  await client.query(
    `INSERT INTO schema_migrations (name)
     SELECT '0001_init.sql' WHERE to_regclass('public.users') IS NOT NULL ON CONFLICT DO NOTHING`,
  );
  const { rows } = await client.query('SELECT name FROM schema_migrations');
  const done = new Set(rows.map((r) => r.name));
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    console.log(`applying ${name}`);
    await client.query('BEGIN');
    try {
      await client.query(readFileSync(join(dir, name), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`${name}: ${err.message}`);
    }
  }
  console.log('migrations up to date');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await client.query('SELECT pg_advisory_unlock($1)', [LOCK]).catch(() => {});
  await client.end();
}
