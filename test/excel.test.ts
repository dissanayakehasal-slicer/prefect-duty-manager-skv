import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { buildXlsx, parseXlsx, zipParts } from '../src/worker/xlsx.ts';
import { importXlsx, exportXlsx, exportTemplateXlsx } from '../src/worker/school.ts';
import worker from '../src/worker/index.ts';

const enc = new TextEncoder();
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

function memoryDb() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) db.exec(readFileSync('migrations/' + f, 'utf8'));
  const stmt = (sql: string, a: any[] = []): any => ({
    bind: (...x: any[]) => stmt(sql, x),
    run: async () => db.prepare(sql).run(...a),
    first: async () => db.prepare(sql).get(...a) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...a) })
  });
  const env = { DB: { prepare: stmt, batch: async (ops: any[]) => {
    db.exec('BEGIN');
    try { for (const o of ops) await o.run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  } }, SETUP_TOKEN: 't' };
  return { db, env };
}

test('xlsx reader accepts stored and deflated workbooks, shared strings and formula cache', async () => {
  const prefects = [
    ['full_name', 'grade', 'class'],
    ['නිමල් Perera', 12, '7C'],
    ['=cmd|" /a', 11, '8A']
  ];
  for (const method of [0, 8] as const) {
    const parsed = await parseXlsx(await buildXlsx('Prefects', prefects, method));
    assert.deepEqual(parsed.header, ['full_name', 'grade', 'class']);
    assert.equal(parsed.lines[0].cells[0], 'නිමල් Perera');
    assert.equal(parsed.lines[0].cells[1], '12');
    assert.equal(parsed.lines[1].cells[0], '=cmd|" /a');
  }
  const stored = new TextDecoder().decode(await buildXlsx('Prefects', prefects, 0));
  assert.match(stored, /inlineStr/);
  assert.doesNotMatch(stored, /<f[\s>]/);

  const sheet = `<?xml version="1.0" encoding="UTF-8"?>
<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData>
<x:row r="1"><x:c r="E1" t="s"><x:v>4</x:v></x:c><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="s"><x:v>1</x:v></x:c><x:c r="C1" t="s"><x:v>2</x:v></x:c><x:c r="D1" t="s"><x:v>3</x:v></x:c></x:row>
<x:row r="2"/>
<x:row r="4"><x:c r="A4" t="s"><x:v>5</x:v></x:c><x:c r="C4"><x:f>3+3</x:f><x:v>6</x:v></x:c><x:c r="D4"><x:v>1</x:v></x:c><x:c r="E4"><x:v>2</x:v></x:c></x:row>
<x:row r="5"><x:c r="A5" t="s"><x:v>6</x:v></x:c><x:c r="D5"><x:v>2</x:v></x:c><x:c r="E5"><x:v>1</x:v></x:c></x:row>
<x:row r="7"><x:c r="A7" t="inlineStr"><x:is><x:t>Other</x:t></x:is></x:c><x:c r="B7" t="inlineStr"><x:is><x:t>No Such</x:t></x:is></x:c><x:c r="D7"><x:v>1</x:v></x:c><x:c r="E7"><x:v>1</x:v></x:c></x:row>
<x:row r="8"><x:c r="A8" t="s"><x:v>5</x:v></x:c><x:c r="D8"><x:v>1</x:v></x:c><x:c r="E8"><x:v>1</x:v></x:c></x:row>
</x:sheetData></x:worksheet>`;
  const shared = `<?xml version="1.0" encoding="UTF-8"?>
<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<x:si><x:t>name</x:t></x:si><x:si><x:t>section</x:t></x:si><x:si><x:t>grade</x:t></x:si>
<x:si><x:t>min_prefects</x:t></x:si><x:si><x:t>max_prefects</x:t></x:si>
<x:si><x:t>Hall</x:t><x:rPh sb="0" eb="1"><x:t>IGNORE</x:t></x:rPh></x:si>
<x:si><x:r><x:t>Main</x:t></x:r><x:r><x:t> Gate</x:t></x:r></x:si>
</x:sst>`;
  const poison = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>poison</t></is></c></row></sheetData></worksheet>`;
  const packed = await zipParts({
    'xl/': new Uint8Array(),
    'xl/workbook.xml': enc.encode(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Venues" sheetId="1" r:id="rId1"/><sheet name="Ignore" sheetId="2" r:id="rId2"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': enc.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`),
    'xl/worksheets/sheet1.xml': enc.encode(sheet),
    'xl/worksheets/sheet2.xml': enc.encode(poison),
    'xl/sharedStrings.xml': enc.encode(shared)
  });
  const grid = await parseXlsx(packed);
  assert.deepEqual(grid.header, ['name', 'section', 'grade', 'min_prefects', 'max_prefects']);
  assert.equal(grid.lines[0].line, 4);
  assert.equal(grid.lines[0].cells[0], 'Hall');
  assert.equal(grid.lines[0].cells[2], '6');
  assert.equal(grid.lines.map(l => l.cells[0]).join('|'), 'Hall|Main Gate|Other|Hall');
  assert.equal(JSON.stringify(grid).includes('poison'), false);
  await assert.rejects(parseXlsx(Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0)), /xlsx/);
});

test('excel import uses the CSV checks and does not write on preview', async () => {
  const { db, env } = memoryDb();
  db.exec("INSERT INTO users (id,username,password_hash,role) VALUES ('u','root','x','super_admin')");
  db.exec("INSERT INTO sections (id,name) VALUES ('s','Science')");
  const admin = { id: 'u', role: 'admin' };
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as any).n;
  for (const role of ['visitor', 'duty_editor']) {
    assert.equal((await importXlsx('venues', { xlsx: 'aa' }, { role }, env)).status, 403);
    assert.equal((await exportXlsx('venues', { role }, env)).status, 403);
    assert.equal((await exportTemplateXlsx('prefects', { role })).status, 403);
  }
  assert.equal((await importXlsx('venues', { csv: 'a', xlsx: 'aa' }, admin, env)).status, 400);
  assert.equal((await importXlsx('venues', { xlsx: '!!!!' }, admin, env)).status, 400);
  assert.equal((await importXlsx('venues', { xlsx: b64(Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0)) }, admin, env)).status, 400);

  const sheet = `<?xml version="1.0" encoding="UTF-8"?>
<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData>
<x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="s"><x:v>1</x:v></x:c><x:c r="C1" t="s"><x:v>2</x:v></x:c><x:c r="D1" t="s"><x:v>3</x:v></x:c><x:c r="E1" t="s"><x:v>4</x:v></x:c></x:row>
<x:row r="4"><x:c r="A4" t="s"><x:v>5</x:v></x:c><x:c r="B4" t="s"><x:v>7</x:v></x:c><x:c r="C4"><x:f>3+3</x:f><x:v>6</x:v></x:c><x:c r="D4"><x:v>1</x:v></x:c><x:c r="E4"><x:v>2</x:v></x:c></x:row>
<x:row r="5"><x:c r="A5" t="s"><x:v>6</x:v></x:c><x:c r="D5"><x:v>2</x:v></x:c><x:c r="E5"><x:v>1</x:v></x:c></x:row>
<x:row r="7"><x:c r="A7" t="inlineStr"><x:is><x:t>Other</x:t></x:is></x:c><x:c r="B7" t="inlineStr"><x:is><x:t>No Such</x:t></x:is></x:c><x:c r="D7"><x:v>1</x:v></x:c><x:c r="E7"><x:v>1</x:v></x:c></x:row>
<x:row r="8"><x:c r="A8" t="s"><x:v>5</x:v></x:c><x:c r="B8" t="s"><x:v>7</x:v></x:c><x:c r="D8"><x:v>1</x:v></x:c><x:c r="E8"><x:v>1</x:v></x:c></x:row>
</x:sheetData></x:worksheet>`;
  const shared = `<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<x:si><x:t>name</x:t></x:si><x:si><x:t>section</x:t></x:si><x:si><x:t>grade</x:t></x:si>
<x:si><x:t>min_prefects</x:t></x:si><x:si><x:t>max_prefects</x:t></x:si>
<x:si><x:t>Hall</x:t><x:rPh sb="0" eb="1"><x:t>IGNORE</x:t></x:rPh></x:si>
<x:si><x:r><x:t>Main</x:t></x:r><x:r><x:t> Gate</x:t></x:r></x:si>
<x:si><x:t>science</x:t></x:si></x:sst>`;
  const mixed = b64(await zipParts({
    'xl/workbook.xml': enc.encode(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Venues" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': enc.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`),
    'xl/worksheets/sheet1.xml': enc.encode(sheet),
    'xl/sharedStrings.xml': enc.encode(shared)
  }));
  const preview: any = await (await importXlsx('venues', { xlsx: mixed }, admin, env)).json();
  assert.equal(count('venues'), 0);
  assert.equal(preview.rows.length, 1);
  assert.equal(preview.rows[0].name, 'Hall');
  assert.equal(preview.rows[0].section_id, 's');
  assert.equal(preview.rows[0].grade, 6);
  assert.deepEqual(preview.errors.map((e: any) => `${e.line}:${e.error}`), [
    '5:Invalid max_prefects', '7:Invalid section', '8:Duplicate'
  ]);
  assert.equal((await importXlsx('venues', { xlsx: mixed, confirm: true }, admin, env)).status, 400);
  assert.equal(count('venues'), 0);

  const good = await buildXlsx('Venues', [
    ['max_prefects', 'name', 'min_prefects', 'grade', 'section'],
    [2, '=Gate', 1, null, null],
    [1, 'Lab', 1, 10, 'SCIENCE']
  ]);
  assert.equal((await importXlsx('venues', { xlsx: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${b64(good)}` }, admin, env)).status, 200);
  assert.equal((await importXlsx('venues', { xlsx: b64(good), confirm: true }, admin, env)).status, 201);
  assert.equal(count('venues'), 2);
  assert.equal((await importXlsx('venues', { xlsx: b64(good), confirm: true }, admin, env)).status, 400);
  assert.equal(count('change_events'), 2);
  const again = await parseXlsx(new Uint8Array(await (await exportXlsx('venues', admin, env)).arrayBuffer()));
  assert.deepEqual(again.lines.map(l => l.cells[0]), ['=Gate', 'Lab']);
  const lab = again.lines[1].cells;
  assert.equal(lab[1], 'Science');
  assert.equal(lab[2], '10');

  const tooMany = [['name', 'section', 'grade', 'min_prefects', 'max_prefects'], ...Array.from({ length: 1001 }, (_, i) => [`V${i}`, null, null, 1, 1])];
  const over: any = await (await importXlsx('venues', { xlsx: b64(await buildXlsx('Venues', tooMany)) }, admin, env)).json();
  assert.equal(over.error, 'Import 1 to 1000 rows');
  const missing: any = await (await importXlsx('venues', { xlsx: b64(await buildXlsx('Venues', [['name'], ['Only']])) }, admin, env)).json();
  assert.match(missing.error, /Required columns/);

  const people = await buildXlsx('Prefects', [
    ['full_name', 'class', 'grade', 'gender'],
    ['නිමල් Perera', '7C', 12, 'Female'],
    ['Maya Perera', '8A', 10, 'm']
  ]);
  const peoplePreview: any = await (await importXlsx('prefects', { xlsx: b64(people) }, admin, env)).json();
  assert.equal(peoplePreview.rows.length, 2);
  assert.equal(peoplePreview.rows[0].class, '7C');
  assert.ok(!('section_id' in peoplePreview.rows[0]));
  assert.equal((await importXlsx('prefects', { xlsx: b64(people), confirm: true }, admin, env)).status, 201);
  const back = await parseXlsx(new Uint8Array(await (await exportXlsx('prefects', admin, env)).arrayBuffer()));
  assert.equal(back.lines[0].cells[0], 'නිමල් Perera');
  assert.equal(back.lines[0].cells[1], '12');
  assert.equal(back.header[0], 'full_name');
  assert.equal(back.lines[0].cells[2], 'Female');
  assert.equal(back.lines[1].cells[2], 'Male');
  assert.equal(back.lines[0].cells[3], '7C');
  const classOnlyDifference = await buildXlsx('Prefects', [
    ['full_name', 'grade', 'class'],
    ['Maya Perera', 10, 'Other']
  ]);
  const duplicatePrefect: any = await (await importXlsx('prefects', { xlsx: b64(classOnlyDifference) }, admin, env)).json();
  assert.deepEqual(duplicatePrefect.errors, [{ line: 2, error: 'Duplicate' }]);
  const templateResponse = await exportTemplateXlsx('prefects', admin);
  assert.equal(templateResponse.status, 200);
  assert.match(templateResponse.headers.get('content-disposition') ?? '', /prefects-template\.xlsx/);
  const template = await parseXlsx(new Uint8Array(await templateResponse.arrayBuffer()));
  assert.deepEqual(template.header, ['full_name', 'grade', 'gender', 'class']);
  assert.equal(template.lines.length, 0);
  const invalidGender = await buildXlsx('Prefects', [
    ['full_name', 'grade', 'class', 'gender'],
    ['Invalid Gender', 10, 'A', 'unknown']
  ]);
  const invalidPreview: any = await (await importXlsx('prefects', { xlsx: b64(invalidGender) }, admin, env)).json();
  assert.deepEqual(invalidPreview.errors.map((e: any) => `${e.line}:${e.error}`), ['2:Invalid gender']);
  assert.equal(count('prefects'), 2);
});

test('excel routes enforce roles', async () => {
  const { env } = memoryDb();
  const call = (method: string, path: string, body?: object, headers: Record<string, string> = {}) =>
    worker.fetch(new Request('https://x.test' + path, {
      method, headers: { origin: 'https://x.test', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined
    }), env);
  const su = { username: 'root', password: 'correct-horse-1' };
  assert.equal((await call('POST', '/api/setup', su, { 'x-setup-token': 't' })).status, 201);
  const root = { cookie: (await call('POST', '/api/login', su)).headers.get('set-cookie')!.split(';')[0] };
  for (const role of ['duty_editor', 'visitor'])
    assert.equal((await call('POST', '/api/users', { username: role, password: su.password, role }, root)).status, 201);
  const login = async (username: string) => ({ cookie: (await call('POST', '/api/login', { username, password: su.password })).headers.get('set-cookie')!.split(';')[0] });
  const file = b64(await buildXlsx('Venues', [['name', 'section', 'grade', 'min_prefects', 'max_prefects'], ['Hall', null, null, 1, 2]]));
  assert.equal((await call('POST', '/api/import/venues.xlsx', { xlsx: file })).status, 401);
  assert.equal((await call('GET', '/api/export/venues.xlsx')).status, 401);
  for (const role of ['duty_editor', 'visitor']) {
    const c = await login(role);
    assert.equal((await call('POST', '/api/import/venues', { xlsx: file }, c)).status, 403);
    assert.equal((await call('GET', '/api/export/venues.xlsx', undefined, c)).status, 403);
    assert.equal((await call('GET', '/api/templates/prefects.xlsx', undefined, c)).status, 403);
    assert.equal((await call('GET', '/api/venues', undefined, c)).status, 200);
  }
  assert.equal((await call('POST', '/api/import/venues.xlsx', { xlsx: file, confirm: true }, root)).status, 201);
  const exported = await call('GET', '/api/export/venues.xlsx', undefined, root);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type') ?? '', /spreadsheetml/);
  assert.match(exported.headers.get('content-disposition') ?? '', /venues\.xlsx/);
  const grid = await parseXlsx(new Uint8Array(await exported.arrayBuffer()));
  assert.equal(grid.lines[0].cells[0], 'Hall');
  const template = await call('GET', '/api/templates/prefects.xlsx', undefined, root);
  assert.equal(template.status, 200);
  assert.match(template.headers.get('content-disposition') ?? '', /prefects-template\.xlsx/);
  const templateGrid = await parseXlsx(new Uint8Array(await template.arrayBuffer()));
  assert.deepEqual(templateGrid.header, ['full_name', 'grade', 'gender', 'class']);
  const prefect = await call('POST', '/api/prefects', { full_name: 'Class Prefect', grade: 12, class: '7C' }, root);
  assert.equal(prefect.status, 201);
  const prefectId = (await prefect.json() as any).id;
  const prefectList = await call('GET', '/api/prefects', undefined, root);
  const [listedPrefect] = await prefectList.json() as any[];
  assert.equal(listedPrefect.class, '7C');
  assert.equal(listedPrefect.available_for_section_lead, 1);
  assert.ok(!('section_id' in listedPrefect));
  assert.equal((await call('POST', '/api/sections', { name: 'Science', head_prefect_id: prefectId }, root)).status, 201);
  const linkedList = await call('GET', '/api/prefects', undefined, root);
  assert.equal((await linkedList.json() as any[])[0].available_for_section_lead, 0);
  const csv = await call('GET', '/api/export/venues', undefined, root);
  assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
});
