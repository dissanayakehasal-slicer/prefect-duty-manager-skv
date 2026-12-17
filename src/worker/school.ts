// Settings, and CSV / Excel import/export for prefects and venues.
import { TABLES, reply } from './data.ts';
import { buildXlsx, parseXlsx, XlsxError } from './xlsx.ts';
const KEYS = ['school_name', 'academic_year', 'term'];
const HEAD = 'INSERT INTO change_events (batch_id,user_id,category,table_name,record_id,before_json,after_json)';
const isAdmin = (r: string) => r === 'super_admin' || r === 'admin';

export async function settings(method: string, body: any, me: any, env: any) {
  if (!isAdmin(me.role)) return reply({ error: 'Forbidden' }, 403);
  if (method === 'GET') return reply((await env.DB.prepare('SELECT * FROM settings').all()).results);
  const entries = Object.entries(body);
  if (method !== 'PUT' || !entries.length || entries.some(([k, v]) => !KEYS.includes(k) || typeof v !== 'string' || !v.trim() || v.length > 100))
    return reply({ error: 'Invalid settings' }, 400);
  const batch = crypto.randomUUID();
  await env.DB.batch(entries.flatMap(([k, v]) => [
    env.DB.prepare(`${HEAD} VALUES (?,?,'settings','settings',?,(SELECT json_object('key',key,'value',value) FROM settings WHERE key=?),?)`)
      .bind(batch, me.id, k, k, JSON.stringify({ key: k, value: v })),
    env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k, v)]));
  return reply({ ok: true });
}

export function parseCsv(s: string) {
  const rows: string[][] = [[]]; let cell = '', quoted = false;
  s = s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') cell += s[++i]; else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === ',' || c === '\n') { rows.at(-1)!.push(cell.trim()); cell = ''; if (c === '\n') rows.push([]); }
    else cell += c;
  }
  rows.at(-1)!.push(cell.trim());
  if (quoted) throw new Error('Unclosed quote');
  return rows.filter(r => r.some(Boolean));
}

const COLUMNS: Record<string, string[]> = {
  prefects: ['full_name', 'grade', 'gender', 'class'],
  venues: ['name', 'section', 'grade', 'min_prefects', 'max_prefects']
};
const keyOf = (t: string, r: any) => (t === 'venues' ? r.name : `${r.full_name}|${r.grade}`).toLowerCase();
const all = async (env: any, sql: string) => (await env.DB.prepare(sql).all()).results as any[];
const exportRows = (table: string, env: any) => all(env, table === 'venues'
  ? 'SELECT t.*, s.name AS section FROM venues t LEFT JOIN sections s ON s.id=t.section_id'
  : 'SELECT * FROM prefects');

async function commitImport(table: string, header: string[], lines: { line: number; cells: string[] }[], me: any, env: any, confirm: boolean) {
  const cols = COLUMNS[table];
  header = header.map((value, i) => (i === 0 ? value.replace(/^\uFEFF/, '') : value).trim().toLowerCase());
  const required = cols.filter(column => column !== 'section' && column !== 'class' && !(table === 'prefects' && column === 'gender'));
  if (required.some(c => !header.includes(c))) return reply({ error: `Required columns: ${required.join(', ')}` }, 400);
  if (!lines.length || lines.length > 1000) return reply({ error: 'Import 1 to 1000 rows' }, 400);
  const sections = new Map((await all(env, 'SELECT id,name FROM sections')).map(s => [s.name.toLowerCase(), s.id]));
  const seen = new Set((await all(env, `SELECT * FROM ${table}`)).map(r => keyOf(table, r)));
  const errors: { line: number; error: string }[] = [], rows: any[] = [];
  for (const { line, cells } of lines) {
    const raw: any = Object.fromEntries(cols.map(c => [c, header.includes(c) ? cells[header.indexOf(c)] ?? '' : '']));
    const num = (v: string) => v === '' ? null : Number(v);
    const row: any = { active: 1, ...(table === 'venues' && { section_id: null }),
      ...(table === 'prefects' && { position: null, gender: null, class: null }) };
    for (const c of cols) if (c !== 'section')
      row[c] = c === 'class' ? raw[c] || null : /grade|prefects/.test(c) ? num(raw[c]) : raw[c];
    if (table === 'prefects') {
      const gender = String(raw.gender ?? '').trim().toLowerCase();
      row.gender = gender === '' ? null : ['m', 'male'].includes(gender) ? 'M'
        : ['f', 'female'].includes(gender) ? 'F' : raw.gender;
    }
    if (table === 'venues') row.section_id = raw.section ? sections.get(String(raw.section).toLowerCase()) ?? null : null;
    const bad = Object.entries(TABLES[table]).filter(([c, [check]]) => !check(row[c])).map(([c]) => c === 'section_id' ? 'section' : c);
    if (table === 'venues' && raw.section && !row.section_id && !bad.includes('section')) bad.push('section');
    if (table === 'venues' && row.max_prefects < row.min_prefects) bad.push('max_prefects');
    const error = bad.length ? `Invalid ${[...new Set(bad)].join(', ')}` : seen.has(keyOf(table, row)) ? 'Duplicate' : '';
    if (error) errors.push({ line, error });
    else { seen.add(keyOf(table, row)); rows.push({ id: crypto.randomUUID(), ...row }); }
  }
  if (!confirm) return reply({ rows, errors });
  if (errors.length) return reply({ error: 'Fix all errors before importing', errors }, 400);
  const batch = crypto.randomUUID();
  try {
    const ops: any[] = [];
    const cols = Object.keys(rows[0]);
    for (let offset = 0; offset < rows.length; offset += 10) {
      const group = rows.slice(offset, offset + 10);
      const rowSlots = group.map(() => `(${cols.map(() => '?').join(',')})`).join(',');
      ops.push(env.DB.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${rowSlots}`)
        .bind(...group.flatMap(r => cols.map(col => r[col]))));
      const recordIds = group.map(row => row.id);
      const stored = `json_object(${cols.map(c => `'${c}',${c}`).join(',')})`;
      ops.push(env.DB.prepare(`${HEAD} SELECT ?,?,?,?,id,NULL,${stored} FROM ${table}
        WHERE id IN (${recordIds.map(() => '?').join(',')})`).bind(batch, me.id, table, table, ...recordIds));
    }
    await env.DB.batch(ops);
  } catch (e) {
    if (/unique constraint/i.test(String(e))) return reply({ error: 'That name is already used' }, 409);
    if (/foreign key constraint/i.test(String(e))) return reply({ error: 'A linked record does not exist' }, 409);
    throw e;
  }
  return reply({ imported: rows.length }, 201);
}

export async function importCsv(table: string, body: any, me: any, env: any) {
  if (!isAdmin(me.role)) return reply({ error: 'Forbidden' }, 403);
  if (body.xlsx !== undefined) return reply({ error: 'Send CSV or Excel, not both' }, 400);
  if (typeof body.csv !== 'string' || body.csv.length > 200_000) return reply({ error: 'Send a CSV under 200 KB' }, 400);
  let data: string[][];
  try { data = parseCsv(body.csv); } catch { return reply({ error: 'CSV has an unclosed quote' }, 400); }
  const [header = [], ...lines] = data;
  return commitImport(table, header, lines.map((cells, i) => ({ line: i + 2, cells })), me, env, body.confirm === true);
}

export async function importXlsx(table: string, body: any, me: any, env: any) {
  if (!isAdmin(me.role)) return reply({ error: 'Forbidden' }, 403);
  if (body.csv !== undefined) return reply({ error: 'Send CSV or Excel, not both' }, 400);
  if (typeof body.xlsx !== 'string' || body.xlsx.length > 2_000_000) return reply({ error: 'Send a base64 .xlsx under 1 MB' }, 400);
  const cleaned = body.xlsx.replace(/^data:[^,]*,/, '').replace(/\s/g, '');
  let bytes: Uint8Array;
  try {
    const bin = atob(cleaned);
    bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  } catch { return reply({ error: 'Send a base64 .xlsx under 1 MB' }, 400); }
  if (!bytes.length || bytes.length > 1_000_000) return reply({ error: 'Send a base64 .xlsx under 1 MB' }, 400);
  try {
    const grid = await parseXlsx(bytes);
    return await commitImport(table, grid.header, grid.lines, me, env, body.confirm === true);
  } catch (e) {
    return reply({ error: e instanceof XlsxError ? e.message : 'Excel file could not be read. Use .xlsx (not the older .xls).' }, 400);
  }
}

export async function exportCsv(table: string, me: any, env: any) {
  if (!isAdmin(me.role)) return reply({ error: 'Forbidden' }, 403);
  const cols = COLUMNS[table];
  const rows = await exportRows(table, env);
  // Prefix formula characters so spreadsheets treat the cell as text.
  const cell = (v: any) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const value = (row: any, column: string) => column === 'gender'
    ? row.gender === 'M' ? 'Male' : row.gender === 'F' ? 'Female' : ''
    : row[column];
  const csv = [cols.join(','), ...rows.map(r => cols.map(c => cell(value(r, c))).join(','))].join('\r\n');
  return new Response('\uFEFF' + csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store',
    'content-disposition': `attachment; filename="${table}.csv"` } });
}

const NUMERIC = new Set(['grade', 'min_prefects', 'max_prefects']);

export async function exportXlsx(table: string, me: any, env: any) {
  if (!isAdmin(me.role)) return reply({ error: 'Forbidden' }, 403);
  const cols = COLUMNS[table];
  const records = await exportRows(table, env);
  const grid = [cols, ...records.map(r => cols.map(c => {
    const v = c === 'gender' ? r.gender === 'M' ? 'Male' : r.gender === 'F' ? 'Female' : null : r[c];
    if (v == null || v === '') return null;
    return NUMERIC.has(c) ? Number(v) : String(v);
  }))];
  const bytes = await buildXlsx(table === 'prefects' ? 'Prefects' : 'Venues', grid);
  return new Response(bytes, { headers: {
    'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'cache-control': 'no-store',
    'content-disposition': `attachment; filename="${table}.xlsx"` } });
}

export async function exportTemplateXlsx(table: string, me: any) {
  if (!isAdmin(me.role)) return reply({ error: 'Forbidden' }, 403);
  const cols = COLUMNS[table];
  if (!cols) return reply({ error: 'Not found' }, 404);
  const bytes = await buildXlsx(table === 'prefects' ? 'Prefects' : 'Venues', [cols]);
  return new Response(bytes, { headers: {
    'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'cache-control': 'no-store',
    'content-disposition': `attachment; filename="${table}-template.xlsx"` } });
}
