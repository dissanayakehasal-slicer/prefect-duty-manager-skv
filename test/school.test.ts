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

test('D1 class migration backfills values and clears prefect section links', () => {
  const legacyDb = new DatabaseSync(':memory:');
  for (const file of readdirSync('migrations').sort().filter(file => file < '0009_prefect_class.sql'))
    legacyDb.exec(readFileSync(`migrations/${file}`, 'utf8'));
  legacyDb.exec(`INSERT INTO sections (id,name) VALUES ('science','Science');
    INSERT INTO prefects (id,full_name,grade,section_id) VALUES ('p','Prefect',10,'science');`);
  legacyDb.exec(readFileSync('migrations/0009_prefect_class.sql', 'utf8'));
  const migrated = legacyDb.prepare('SELECT class,section_id FROM prefects WHERE id=?').get('p') as any;
  assert.equal(migrated.class, 'Science');
  assert.equal(migrated.section_id, null);
  legacyDb.close();
});

test('prefects belong to classes and section leads can be selected across classes', async () => {
  const prefectColumns = db.prepare('PRAGMA table_info(prefects)').all().map((column: any) => column.name);
  assert.ok(prefectColumns.includes('class'));
  db.prepare("INSERT INTO sections (id,name) VALUES ('science','Science')").run();
  const created: any = await (await writeData('POST', '/api/prefects', {
    full_name: 'Gender Test Prefect', grade: 10, gender: 'F', class: '7C'
  }, admin, env)).json();
  assert.ok(created.id);
  const savedPrefect = db.prepare('SELECT gender,class FROM prefects WHERE id=?').get(created.id) as any;
  assert.equal(savedPrefect.gender, 'F');
  assert.equal(savedPrefect.class, '7C');

  assert.equal((await writeData('POST', '/api/prefects', {
    full_name: 'Legacy Section Prefect', grade: 10, section_id: 'science'
  }, admin, env)).status, 400);
  assert.equal((await writeData('POST', '/api/prefects', {
    full_name: 'Invalid Gender Prefect', grade: 10, gender: 'female'
  }, admin, env)).status, 400);
  assert.equal((await writeData('PATCH', `/api/prefects/${created.id}`, { gender: 'M' }, admin, env)).status, 200);
  const event: any = db.prepare("SELECT before_json,after_json FROM change_events WHERE record_id=? ORDER BY seq DESC LIMIT 1").get(created.id);
  assert.equal(JSON.parse(event.before_json).gender, 'F');
  assert.equal(JSON.parse(event.after_json).gender, 'M');

  assert.equal((await writeData('PATCH', '/api/sections/science', {
    head_prefect_id: created.id
  }, admin, env)).status, 200);
  assert.equal(db.prepare("SELECT head_prefect_id FROM sections WHERE id='science'").get()?.head_prefect_id, created.id);
  assert.equal((await writeData('PATCH', `/api/prefects/${created.id}`, { class: '8A' }, admin, env)).status, 200);
  assert.equal((await writeData('PATCH', `/api/prefects/${created.id}`, { active: 0 }, admin, env)).status, 409);
  const grade11: any = await (await writeData('POST', '/api/prefects', {
    full_name: 'Grade Eleven Prefect', grade: 11, class: '11B'
  }, admin, env)).json();
  assert.equal((await writeData('PATCH', '/api/sections/science', {
    co_head_prefect_id: grade11.id
  }, admin, env)).status, 200);
  assert.equal((await writeData('PATCH', '/api/sections/science', {
    co_head_prefect_id: created.id
  }, admin, env)).status, 400);
  const junior: any = await (await writeData('POST', '/api/prefects', {
    full_name: 'Junior Section Prefect', grade: 9, class: '6C'
  }, admin, env)).json();
  assert.equal((await writeData('PATCH', '/api/sections/science', {
    co_head_prefect_id: junior.id
  }, admin, env)).status, 200);
  const assigned: any = await (await writeData('POST', '/api/prefects', {
    full_name: 'Currently Assigned Prefect', grade: 11, class: '11A'
  }, admin, env)).json();
  db.prepare("INSERT INTO venues (id,name,min_prefects,max_prefects) VALUES ('assigned-venue','Assigned venue',0,1)").run();
  db.prepare("INSERT INTO allocations (id,academic_year,term,status,created_by) VALUES ('active-duty','2028','1','draft','u')").run();
  db.prepare('INSERT INTO assignments VALUES (?,?,?,?)').run('active-duty', 'assigned-venue', assigned.id, 'manual');
  const roleConflict = await writeData('PATCH', '/api/sections/science', {
    co_head_prefect_id: assigned.id
  }, admin, env);
  assert.equal(roleConflict.status, 409);

  const csv = 'full_name,grade,gender,class\nCSV Female,10,F,A\nCSV Male,11,M,';
  const preview: any = await (await importCsv('prefects', { csv }, admin, env)).json();
  assert.equal(preview.rows[0].gender, 'F');
  assert.equal(preview.rows[1].gender, 'M');
  assert.equal(preview.rows[0].class, 'A');
  assert.equal(preview.rows[1].class, null);
  assert.ok(!('section_id' in preview.rows[0]));
  assert.equal((await importCsv('prefects', { csv, confirm: true }, admin, env)).status, 201);
  const independent: any = await (await importCsv('venues', {
    csv: 'name,grade,min_prefects,max_prefects\nIndependent Gate,,0,1'
  }, admin, env)).json();
  assert.equal(independent.rows[0].section_id, null);
  const exported = await (await exportCsv('prefects', admin, env)).text();
  assert.match(exported.split('\r\n')[0], /^full_name,grade,gender,class$/);
  assert.ok(exported.includes('"CSV Female","10","Female","A"'));
  assert.ok(exported.includes('"CSV Male","11","Male",""'));

  const duplicate: any = await (await importCsv('prefects', {
    csv: 'full_name,grade,class\nCSV Female,10,Z'
  }, admin, env)).json();
  assert.deepEqual(duplicate.errors, [{ line: 2, error: 'Duplicate' }]);

  const legacyState = JSON.stringify({
    id: 'legacy-prefect', full_name: 'Legacy Prefect', grade: 9, gender: null,
    class: 'OldClass', section_id: 'old-section', position: null, active: 1
  });
  db.prepare(`INSERT INTO change_events
    (batch_id,user_id,category,table_name,record_id,before_json,after_json)
    VALUES ('legacy-prefect-batch','u','prefects','prefects','legacy-prefect',NULL,?)`).run(legacyState);
  const historyRequest = (method: string, path: string, body: any = {}) =>
    history(method, new URL(`https://x.test${path}`), body, admin, env);
  const historyRows: any[] = await (await historyRequest('GET', '/api/history')).json();
  const legacyEvent = historyRows.find(row => row.batch_id === 'legacy-prefect-batch');
  assert.ok(legacyEvent.after_json.includes('OldClass'));
  assert.ok(!legacyEvent.after_json.includes('section_id'));
  const undo: any = await (await historyRequest('GET', '/api/history/undo/legacy-prefect-batch/preview')).json();
  assert.ok(!('section_id' in undo.changes[0].before));
  assert.equal(undo.changes[0].before.class, 'OldClass');
  assert.equal((await historyRequest('POST', '/api/history/undo/legacy-prefect-batch', { version: undo.version })).status, 409);
});
