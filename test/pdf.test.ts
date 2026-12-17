import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { PDFDocument } from 'pdf-lib';
import { decodePDFRawStream } from 'pdf-lib/cjs/core/streams/decode.js';
import { exportDutyPdf, uploadLogo } from '../src/worker/pdf.ts';
import worker from '../src/worker/index.ts';
import { sha256 } from '../src/worker/auth.ts';

const db = new DatabaseSync(':memory:');
for (const file of readdirSync('migrations').sort()) db.exec(readFileSync(`migrations/${file}`, 'utf8'));
const stmt = (sql: string, args: any[] = []): any => ({
  bind: (...values: any[]) => stmt(sql, values),
  run: async () => db.prepare(sql).run(...args),
  first: async () => db.prepare(sql).get(...args) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...args) })
});
const data = new Map<string, Uint8Array>();
const env = {
  DB: { prepare: stmt, batch: async (ops: any[]) => {
    db.exec('BEGIN');
    try { for (const op of ops) await op.run(); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  } },
  ASSETS: { fetch: async () => new Response(readFileSync('assets/logo.png')) },
  R2: {
    put: async (key: string, value: Uint8Array) => data.set(key, value),
    get: async (key: string) => {
      const value = data.get(key);
      return value ? { arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) } : null;
    },
    delete: async (key: string) => data.delete(key)
  }
};

test('logo upload is role-checked and English-only PDF export paginates', async () => {
  db.exec("INSERT INTO users (id,username,password_hash,role) VALUES ('u','root','x','admin'); INSERT INTO allocations (id,academic_year,term,status,created_by) VALUES ('a','2027','1','confirmed','u')");
  const image = readFileSync('assets/logo.png');
  const base64 = Buffer.from(image).toString('base64');
  assert.equal((await uploadLogo(new Request('https://x.test/api/assets/logo'), { image: `data:image/png;base64,${base64}` }, { id: 'u', role: 'visitor' }, env)).status, 403);
  assert.equal((await uploadLogo(new Request('https://x.test/api/assets/logo'), { image: `data:image/png;base64,${base64}` }, { id: 'u', role: 'admin' }, env)).status, 200);
  const duties = Array.from({ length: 60 }, (_, i) => ({
    venue: `Hall ${i}`, section: i % 2 ? 'Science' : null,
    name: i === 0 ? 'නිමල් පෙරේරා' : `Prefect ${i}`, grade: i === 0 ? 10 : 12,
    gender: i === 0 ? 'F' : 'M', class: 'LegacyClassValue', section_id: 'LegacySectionValue'
  }));
  duties.push(
    { venue: '7C', section: 'Section 7C', name: 'Prefect Two', grade: 11, gender: 'F' },
    { venue: '7C', section: 'Section 7C', name: 'Prefect One', grade: 12, gender: 'M' }
  );
  const snapshot = { name: 'Annual Sports Meet', academic_year: '2027', term: '1', settings: [{ key: 'school_name', value: 'School' }],
    head_board: [{ name: 'Head Board Member', grade: 13, gender: 'M', position: 'deputy_head' }],
    section_leaders: [
      { name: 'Science Head', role: 'Section Head', section: 'Science', grade: 11, gender: 'F' },
      { name: 'Science Co-head', role: 'Section Co-head', section: 'Science', grade: 10, gender: 'M' }
    ],
    unfilled_venues: [{ venue: 'Main Gate', section: null, missing: 1 }], duties };
  db.prepare('INSERT INTO allocation_snapshots (id,allocation_id,data_json,created_by) VALUES (?,?,?,?)')
    .run('s', 'a', JSON.stringify(snapshot), 'u');
  const updatedSnapshot = { ...snapshot, duties: [...duties,
    { venue: 'Updated venue', section: 'Science', name: 'Latest Version Prefect', grade: 12, gender: 'F' }] };
  db.prepare('INSERT INTO allocation_snapshots (id,allocation_id,allocation_version,data_json,created_by) VALUES (?,?,?,?,?)')
    .run('s2', 'a', 1, JSON.stringify(updatedSnapshot), 'u');
  const response = await exportDutyPdf('a', { role: 'duty_editor' }, env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/pdf/);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() >= 2);
  assert.ok(pdf.getPageCount() <= 3, 'compact layout should fit this 62-duty sample within three pages');
  assert.ok(bytes.length > 10_000);
  const pdfPages = pdf.getPages().map(page => {
    const contents: any = page.node.Contents();
    const refs = contents && typeof contents.size === 'function'
      ? Array.from({ length: contents.size() }, (_, i) => contents.get(i))
      : contents ? [contents] : [];
    return refs.map((ref: any) => {
      const stream = ref.objectNumber === undefined ? ref : pdf.context.lookup(ref);
      return new TextDecoder().decode(decodePDFRawStream(stream as Parameters<typeof decodePDFRawStream>[0]).decode());
    }).join('\n').replace(/<([0-9A-F]+)> Tj/g, (_, hex: string) => Buffer.from(hex, 'hex').toString('ascii'));
  });
  const pdfText = pdfPages.join('\n');
  assert.ok(pdfText.includes('Sujatha Vidyalaya'));
  assert.ok(pdfText.includes('Deputy Head Prefect'));
  assert.ok(pdfText.includes('Annual Sports Meet'));
  assert.ok(pdfText.includes('SECTION LEADERS'));
  assert.ok(pdfText.includes('Science Head (Section Head, G11,F)'));
  assert.ok(pdfText.includes('Science Co-head (Section Co-head, G10,M)'));
  assert.ok(pdfText.indexOf('SECTION LEADERS') < pdfText.indexOf('Science Head (Section Head, G11,F)'));
  assert.ok(pdfText.indexOf('Science Head (Section Head, G11,F)') < pdfText.indexOf('Section 7C'));
  assert.ok(pdfText.includes('(G13,M)'));
  assert.ok(pdfText.includes('(G10,F)'));
  assert.ok(pdfText.includes('1. Prefect One (G12,M)'));
  assert.ok(pdfText.includes('2. Prefect Two (G11,F)'));
  assert.ok(pdfText.includes('Latest Version Prefect'));
  assert.equal((pdfText.match(/7C/g) ?? []).length, 2);
  assert.equal(pdfPages.filter(page => page.includes('Section 7C')).length, 1);
  assert.equal(pdfPages.filter(page => page.includes('Science')).length, 1);
  assert.equal(pdfPages.filter(page => page.includes('Independent venues')).length, 1);
  assert.ok(pdfText.indexOf('Independent venues') > pdfText.indexOf('Section 7C'));
  assert.ok(!pdfText.includes('UNFILLED VENUES'));
  assert.ok(!pdfText.includes('Main Gate'));
  assert.ok(!pdfText.includes('needed'));
  assert.ok(!pdfText.includes('LegacyClassValue'));
  assert.ok(!pdfText.includes('LegacySectionValue'));

  const token = 'a'.repeat(64);
  db.prepare("INSERT INTO sessions VALUES (?,?,'2099-01-01 00:00:00')").run(await sha256(token), 'u');
  const snapshotResponse = await worker.fetch(new Request('https://x.test/api/allocations/a/snapshot', {
    headers: { cookie: `sid=${token}` }
  }), env);
  const publicSnapshot: any = await snapshotResponse.json();
  assert.equal(snapshotResponse.status, 200);
  assert.ok(JSON.stringify(publicSnapshot).includes('Latest Version Prefect'));
  assert.ok(!JSON.stringify(publicSnapshot).includes('LegacyClassValue'));
  assert.ok(!('class' in publicSnapshot.duties[0]));
  assert.ok(!('section_id' in publicSnapshot.duties[0]));
  const csvResponse = await worker.fetch(new Request('https://x.test/api/allocations/a/export.csv', {
    headers: { cookie: `sid=${token}` }
  }), env);
  const csv = await csvResponse.text();
  assert.equal(csvResponse.status, 200);
  assert.match(csv, /category,section,venue,name,grade,gender,position,source/);
  assert.ok(!csv.includes('LegacyClassValue'));
  assert.ok(!csv.includes('LegacySectionValue'));

  db.prepare("DELETE FROM assets WHERE id='school_logo'").run();
  assert.equal((await exportDutyPdf('a', { role: 'duty_editor' }, env)).status, 200);
  assert.equal((await exportDutyPdf('missing', { role: 'admin' }, env)).status, 409);
});
