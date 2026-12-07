#!/usr/bin/env node
/**
 * Minimal forward-only SQL migration runner.
 *
 * Applies every `migrations/NNN_*.sql` file not yet listed in `schema_migrations`,
 * in filename order, each inside its own transaction.
 *
 * CLI:      npm run migrate            (uses DATABASE_URL and optional DB_SCHEMA from .env)
 * Library:  const { migrate } = require('./scripts/migrate'); await migrate({ connectionString, schema })
 */
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const SCHEMA_RE = /^[a-z_][a-z0-9_]{0,62}$/;

async function migrate({ connectionString, schema = 'public', log = console.log }) {
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  if (!SCHEMA_RE.test(schema)) throw new Error(`Invalid schema name: ${schema}`);

  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name        text PRIMARY KEY,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )`);

    const { rows } = await client.query('SELECT name FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.name));
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d{3}_.+\.sql$/.test(f))
      .sort();

    const ran = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        ran.push(file);
        log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }
    if (ran.length === 0) log(`schema "${schema}" is up to date (${files.length} migrations)`);
    return ran;
  } finally {
    await client.end();
  }
}

module.exports = { migrate };

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
  migrate({ connectionString: process.env.DATABASE_URL, schema: process.env.DB_SCHEMA || 'public' })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
