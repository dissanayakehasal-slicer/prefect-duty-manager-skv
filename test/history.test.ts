import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { writeData } from '../src/worker/data.ts';
import { history } from '../src/worker/history.ts';

const db = new DatabaseSync(':memory:');
for (const file of readdirSync('migrations').sort()) db.exec(readFileSync(`migrations/${file}`, 'utf8'));
const stmt = (sql: string, args: any[] = []): any => ({
  bind: (...values: any[]) => stmt(sql, values),
  run: async () => db.prepare(sql).run(...args),
  first: async () => db.prepare(sql).get(...args) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...args) })
});
const env = { DB: { prepare: stmt, batch: async (ops: any[]) => {
  db.exec('BEGIN');
  try { for (const op of ops) await op.run(); db.exec('COMMIT'); }
  catch (error) { db.exec('ROLLBACK'); throw error; }
} } };
db.exec("INSERT INTO users (id,username,password_hash,role) VALUES ('u','root','x','admin')");
const admin = { id: 'u', role: 'admin' };
const request = (method: string, path: string, body: any = {}) =>
  history(method, new URL(`https://x.test${path}`), body, admin, env);

test('history undo, redo, rewind, audit access and role restrictions', async () => {
  assert.equal((await history('GET', new URL('https://x.test/api/history'), {}, { role: 'visitor' }, env)).status, 403);
  const created: any = await (await writeData('POST', '/api/sections', { name: 'Science' }, admin, env)).json();
  const original = db.prepare('SELECT seq,batch_id FROM change_events').get() as any;

  const preview: any = await (await request('GET', `/api/history/undo/${original.batch_id}/preview`)).json();
  assert.equal(preview.changes.length, 1);
  assert.equal((await request('POST', `/api/history/undo/${original.batch_id}`, { version: preview.version })).status, 200);
  assert.equal(db.prepare('SELECT id FROM sections WHERE id=?').get(created.id), undefined);
  assert.equal((await request('POST', `/api/history/undo/${original.batch_id}`, { version: preview.version })).status, 409);

  const redoPreview: any = await (await request('GET', `/api/history/redo/${original.batch_id}/preview`)).json();
  assert.equal((await request('POST', `/api/history/redo/${original.batch_id}`, { version: redoPreview.version })).status, 200);
  assert.equal((db.prepare('SELECT name FROM sections WHERE id=?').get(created.id) as any).name, 'Science');

  const prefect: any = await (await writeData('POST', '/api/prefects', {
    full_name: 'Nimal', grade: 12, section_id: created.id
  }, admin, env)).json();
  const before = db.prepare('SELECT MAX(seq) AS seq FROM change_events').get() as any;
  await writeData('PATCH', `/api/sections/${created.id}`, { head_prefect_id: prefect.id }, admin, env);
  const rewindPreview: any = await (await request('GET', `/api/history/rewind/preview?before=${before.seq}`)).json();
  assert.equal(rewindPreview.changes, 1);
  assert.deepEqual(rewindPreview.conflicts, []);
  assert.equal((await request('POST', '/api/history/rewind', { before: before.seq, version: rewindPreview.version })).status, 200);
  assert.equal((db.prepare('SELECT head_prefect_id FROM sections WHERE id=?').get(created.id) as any).head_prefect_id, null);

  const rows: any[] = await (await request('GET', '/api/history')).json();
  assert.ok(rows.some(row => row.category === 'rewind'));
  const audit = await request('GET', '/api/history/audit');
  assert.equal(audit.status, 200);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM history_guard').get() as any).n, 0);

  const staleRecord: any = await (await writeData('POST', '/api/sections', { name: 'Stale preview' }, admin, env)).json();
  const staleEvent = db.prepare('SELECT batch_id FROM change_events ORDER BY seq DESC LIMIT 1').get() as any;
  const stalePreview: any = await (await request('GET', `/api/history/undo/${staleEvent.batch_id}/preview`)).json();
  await writeData('POST', '/api/sections', { name: 'Concurrent write' }, admin, env);
  assert.equal((await request('POST', `/api/history/undo/${staleEvent.batch_id}`, { version: stalePreview.version })).status, 409);
  assert.ok(db.prepare('SELECT id FROM sections WHERE id=?').get(staleRecord.id));
});

test('first history page does not bind an out-of-range sequence cursor in PostgreSQL', async () => {
  const calls: { sql: string; args: unknown[] }[] = [];
  const postgresEnv = { DB: {
    dialect: 'postgres',
    prepare(sql: string) {
      return { bind(...args: unknown[]) {
        return { all: async () => {
          calls.push({ sql, args });
          return { results: [] };
        } };
      } };
    }
  } };

  const response = await history('GET', new URL('https://x.test/api/history'), {}, admin, postgresEnv);

  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].sql, /e\.seq < \?/);
  assert.deepEqual(calls[0].args, [50]);
});
