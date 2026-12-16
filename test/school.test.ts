import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { settings, importCsv, exportCsv } from '../src/worker/school.ts';
import { writeData } from '../src/worker/data.ts';
import { history } from '../src/worker/history.ts';

const db = new DatabaseSync(':memory:');
for (const f of readdirSync('migrations').sort()) db.exec(readFileSync('migrations/' + f, 'utf8'));
const stmt = (sql: string, a: any[] = []): any => ({ bind: (...x: any[]) => stmt(sql, x),
  run: async () => db.prepare(sql).run(...a), first: async () => db.prepare(sql).get(...a) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...a) }) });
const env = { DB: { prepare: stmt, batch: async (ops: any[]) => {
  db.exec('BEGIN'); try { for (const o of ops) await o.run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } } } };
db.exec("INSERT INTO users (id,username,password_hash,role) VALUES ('u','root','x','super_admin')");
const admin = { id: 'u', role: 'admin' };

test('settings and CSV import/export', async () => {
  for (const role of ['visitor', 'duty_editor']) {
    assert.equal((await settings('GET', {}, { role }, env)).status, 403);
    assert.equal((await settings('PUT', { term: '1' }, { role }, env)).status, 403);
    assert.equal((await importCsv('venues', {}, { role }, env)).status, 403);
    assert.equal((await exportCsv('venues', { role }, env)).status, 403);
  }
  await settings('PUT', { term: '1' }, admin, env);
  await settings('PUT', { term: '2' }, admin, env);
  const csv = 'name,section,grade,min_prefects,max_prefects\n"=Gate, main",,,1,2';
  const count = () => (db.prepare('SELECT COUNT(*) n FROM venues').get() as any).n;
  assert.equal((await importCsv('venues', { csv }, admin, env)).status, 200);
  assert.equal(count(), 0); // preview writes nothing
  assert.equal((await importCsv('venues', { csv, confirm: true }, admin, env)).status, 201);
  assert.equal((await importCsv('venues', { csv, confirm: true }, admin, env)).status, 400); // duplicate
  assert.equal(count(), 1);
  assert.match(await (await exportCsv('venues', admin, env)).text(), /"'=Gate, main"/);
  const bad: any = await (await importCsv('venues', { csv: 'name,section,grade,min_prefects,max_prefects\nHall,No Such,,1,2\n' }, admin, env)).json();
  assert.equal(bad.errors[0].error, 'Invalid section');
  assert.equal(bad.rows.length, 0);
  assert.equal(count(), 1);
  const many = ['name,section,grade,min_prefects,max_prefects',
    ...Array.from({ length: 1000 }, (_, i) => `Import Venue ${i},,,1,2`)].join('\n');
  const imported: any = await (await importCsv('venues', { csv: many, confirm: true }, admin, env)).json();
  assert.equal(imported.imported, 1000);
  assert.equal(count(), 1001);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM change_events').get() as any).n, 1003);
  const importBatch = (db.prepare('SELECT batch_id FROM change_events ORDER BY seq DESC LIMIT 1').get() as any).batch_id;
  const historyRequest = (method: string, path: string, body: any = {}) =>
    history(method, new URL(`https://x.test${path}`), body, admin, env);
  const undoPreview: any = await (await historyRequest('GET', `/api/history/undo/${importBatch}/preview`)).json();
  assert.equal(undoPreview.changes.length, 1000);
  assert.equal((await historyRequest('POST', `/api/history/undo/${importBatch}`, { version: undoPreview.version })).status, 200);
  assert.equal(count(), 1);
  const redoPreview: any = await (await historyRequest('GET', `/api/history/redo/${importBatch}/preview`)).json();
  assert.equal((await historyRequest('POST', `/api/history/redo/${importBatch}`, { version: redoPreview.version })).status, 200);
  assert.equal(count(), 1001);
});

test('prefect gender is validated, editable, and included in change history', async () => {
  const created: any = await (await writeData('POST', '/api/prefects', {
    full_name: 'Gender Test Prefect', grade: 10, gender: 'F', class: 'A'
  }, admin, env)).json();
  assert.ok(created.id);
  assert.equal(db.prepare('SELECT gender FROM prefects WHERE id=?').get(created.id)?.gender, 'F');

  assert.equal((await writeData('POST', '/api/prefects', {
    full_name: 'Invalid Gender Prefect', grade: 10, gender: 'female', class: 'A'
  }, admin, env)).status, 400);
  assert.equal((await writeData('PATCH', `/api/prefects/${created.id}`, { gender: 'M' }, admin, env)).status, 200);
  const event: any = db.prepare("SELECT before_json,after_json FROM change_events WHERE record_id=? ORDER BY seq DESC LIMIT 1").get(created.id);
  assert.equal(JSON.parse(event.before_json).gender, 'F');
  assert.equal(JSON.parse(event.after_json).gender, 'M');

  const csv = 'full_name,grade,gender,class,section\nCSV Female,10,F,A,\nCSV Male,11,M,B,';
  const preview: any = await (await importCsv('prefects', { csv }, admin, env)).json();
  assert.equal(preview.rows[0].gender, 'F');
  assert.equal(preview.rows[1].gender, 'M');
  assert.equal((await importCsv('prefects', { csv, confirm: true }, admin, env)).status, 201);
  const exported = await (await exportCsv('prefects', admin, env)).text();
  assert.ok(exported.includes('"CSV Female","10","Female"'));
  assert.ok(exported.includes('"CSV Male","11","Male"'));
});
