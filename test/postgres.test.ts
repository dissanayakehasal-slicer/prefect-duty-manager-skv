import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresDatabase, toPostgresSql } from '../src/worker/postgres.ts';

test('Postgres SQL adapter translates SQLite placeholders and functions safely', () => {
  const sql = toPostgresSql(`SELECT json_object('name', name, 'literal', '?') FROM prefects
    WHERE gender IS ? AND created_at > datetime('now','-15 minutes')
    AND expires_at > datetime('now') -- ? ignored`);
  assert.match(sql, /jsonb_build_object\('name', name, 'literal', '\?'\)::text/);
  assert.match(sql, /gender IS NOT DISTINCT FROM \$1/);
  assert.match(sql, /to_char\(\(CURRENT_TIMESTAMP - INTERVAL '15 minutes'\) AT TIME ZONE 'UTC'/);
  assert.match(sql, /expires_at > to_char\(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'/);
  assert.match(sql, /-- \? ignored/);
});

test('Postgres batch executes atomically under a serialization lock', async () => {
  const queries: string[] = [];
  const client = {
    async query(sql: string) { queries.push(sql); return { rows: [], rowCount: 1 }; },
    release() { queries.push('RELEASE'); }
  };
  const pool = {
    async query(sql: string) { queries.push(sql); return { rows: [{ id: 'p1' }], rowCount: 1 }; },
    async connect() { return client; }
  };
  const db = createPostgresDatabase(pool);
  assert.deepEqual(await db.prepare('SELECT id FROM prefects WHERE id=?').bind('p1').first(), { id: 'p1' });
  await db.batch([
    db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('school_name', 'Sujatha Vidyalaya'),
    db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('term', '1')
  ]);
  assert.deepEqual(queries, [
    'SELECT id FROM prefects WHERE id=$1',
    'BEGIN',
    'SELECT pg_advisory_xact_lock(804215, 1)',
    'INSERT INTO settings (key,value) VALUES ($1,$2)',
    'INSERT INTO settings (key,value) VALUES ($1,$2)',
    'COMMIT',
    'RELEASE'
  ]);
});

test('Postgres batch rolls back and releases the client after failure', async () => {
  const queries: string[] = [];
  const client = {
    async query(sql: string) {
      queries.push(sql);
      if (sql.startsWith('BROKEN')) throw new Error('query failed');
      return { rows: [], rowCount: 1 };
    },
    release() { queries.push('RELEASE'); }
  };
  const pool = {
    async query(sql: string) { return { rows: [], rowCount: 1 }; },
    async connect() { return client; }
  };
  const db = createPostgresDatabase(pool);
  await assert.rejects(db.batch([db.prepare('BROKEN SQL')]), /query failed/);
  assert.deepEqual(queries, ['BEGIN', 'SELECT pg_advisory_xact_lock(804215, 1)', 'BROKEN SQL', 'ROLLBACK', 'RELEASE']);
});
