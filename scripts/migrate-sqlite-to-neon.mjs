import { Pool } from '@neondatabase/serverless';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const sourcePath = process.argv[2] ? resolve(process.argv[2]) : '';
const connectionString = process.env.DATABASE_URL;
if (!sourcePath || !connectionString) {
  console.error('Usage: DATABASE_URL=<Neon connection string> node scripts/migrate-sqlite-to-neon.mjs <sqlite-file-or-sql-export>');
  process.exitCode = 1;
} else {
  let source;
  let pool;
  try {
    if (sourcePath.toLowerCase().endsWith('.sql')) {
      source = new DatabaseSync(':memory:');
      source.exec(await readFile(sourcePath, 'utf8'));
    } else {
      source = new DatabaseSync(sourcePath, { readOnly: true });
    }

    const tables = new Set(source.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const required = ['users', 'sections', 'prefects', 'venues', 'allocations', 'assignments', 'settings', 'change_events', 'audit_logs', 'allocation_snapshots'];
    const missing = required.filter(table => !tables.has(table));
    if (missing.length) throw new Error(`Source database is missing tables: ${missing.join(', ')}`);

    const prefectColumns = new Set(source.prepare('PRAGMA table_info("prefects")').all().map(row => row.name));
    const prefectFields = ['id', 'full_name', 'grade', 'gender', 'class', 'position', 'active', 'created_at']
      .filter(field => prefectColumns.has(field));
    const rowsByTable = new Map(required.map(table => [table, source.prepare(
      table === 'prefects'
        ? `SELECT ${prefectFields.map(field => `"${field}"`).join(',')} FROM prefects`
        : `SELECT * FROM "${table}"`
    ).all()]));
    pool = new Pool({ connectionString, max: 1 });
    const client = await pool.connect();
    try {
      const existing = await client.query(`
        SELECT 'users' AS name, count(*)::int AS count FROM users
        UNION ALL SELECT 'sections', count(*)::int FROM sections
        UNION ALL SELECT 'prefects', count(*)::int FROM prefects
        UNION ALL SELECT 'venues', count(*)::int FROM venues
        UNION ALL SELECT 'allocations', count(*)::int FROM allocations
        UNION ALL SELECT 'assignments', count(*)::int FROM assignments
        UNION ALL SELECT 'sessions', count(*)::int FROM sessions
        UNION ALL SELECT 'login_attempts', count(*)::int FROM login_attempts
        UNION ALL SELECT 'change_events', count(*)::int FROM change_events
        UNION ALL SELECT 'audit_logs', count(*)::int FROM audit_logs
        UNION ALL SELECT 'allocation_snapshots', count(*)::int FROM allocation_snapshots
        UNION ALL SELECT 'assets', count(*)::int FROM assets
        UNION ALL SELECT 'history_guard', count(*)::int FROM history_guard
      `);
      const populated = existing.rows.filter(row => row.count > 0).map(row => row.name);
      if (populated.length) throw new Error(`Target tables must be empty before migration: ${populated.join(', ')}`);

      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(804215, 1)');
      for (const table of required) {
        const rows = rowsByTable.get(table);
        if (!rows.length) continue;
        const columns = Object.keys(rows[0]);
        for (const row of rows) {
          const values = columns.map(column => row[column]);
          const slots = values.map((_, index) => `$${index + 1}`).join(',');
          const conflict = table === 'settings' ? ' ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value' : '';
          await client.query(`INSERT INTO "${table}" (${columns.map(column => `"${column}"`).join(',')}) VALUES (${slots})${conflict}`, values);
        }
      }
      await client.query(`
        SELECT setval(pg_get_serial_sequence('change_events','seq'),
          COALESCE(MAX(seq),1), MAX(seq) IS NOT NULL) FROM change_events
      `);
      await client.query(`
        SELECT setval(pg_get_serial_sequence('audit_logs','id'),
          COALESCE(MAX(id),1), MAX(id) IS NOT NULL) FROM audit_logs
      `);
      await client.query('COMMIT');
      console.log(`Migrated ${required.reduce((sum, table) => sum + rowsByTable.get(table).length, 0)} records.`);
      console.log('Sessions, rate-limit attempts, and stored logo metadata were not migrated; upload the logo again in Settings.');
    } catch (error) {
      try { await client.query('ROLLBACK'); }
      catch (rollbackError) { console.error('Database rollback failed', rollbackError); }
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    source?.close();
    await pool?.end();
  }
}
