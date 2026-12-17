// Writes for school data. Each change and its history row go in one D1 batch (a transaction).
type Check = (v: any) => boolean;
const text: Check = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 100;
const optText: Check = v => v === null || text(v);
const int = (a: number, b: number): Check => v => Number.isInteger(v) && v >= a && v <= b;
const flag = int(0, 1);
export const TABLES: Record<string, Record<string, [Check, unknown?]>> = { // column: [check, default]
  prefects: { full_name: [text], grade: [int(1, 13)], gender: [v => v === null || ['M', 'F'].includes(v), null],
    section_id: [optText, null],
    position: [v => v === null || ['head', 'deputy_head', 'games_captain', 'deputy_games_captain'].includes(v), null], active: [flag, 1] },
  venues: { name: [text], section_id: [optText, null], grade: [v => v === null || int(1, 13)(v), null],
    min_prefects: [int(0, 100)], max_prefects: [int(0, 100)], active: [flag, 1] },
  sections: { name: [text], head_prefect_id: [optText, null], co_head_prefect_id: [optText, null] }
};
export const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
});

export async function writeData(method: string, path: string, body: any, me: { id: string; role: string }, env: any) {
  const m = /^\/api\/(prefects|venues|sections)(?:\/([\w-]+))?$/.exec(path);
  if (!m) return reply({ error: 'Not found' }, 404);
  if (me.role !== 'super_admin' && me.role !== 'admin') return reply({ error: 'Forbidden' }, 403);
  const [, table, id] = m, spec = TABLES[table], cols = Object.keys(spec);
  if (!((method === 'POST' && !id) || (['PATCH', 'DELETE'].includes(method) && id))) return reply({ error: 'Not found' }, 404);
  if (method !== 'DELETE') {
    const unknown = Object.keys(body).find(c => !cols.includes(c));
    if (unknown) return reply({ error: `Unknown field ${unknown}` }, 400);
    if (method === 'PATCH' && !Object.keys(body).length)
      return reply({ error: 'Provide at least one field' }, 400);
  }
  const current = id ? await env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(id).first() : null;
  if (id && !current) return reply({ error: 'Not found' }, 404);

  const rowId = id ?? crypto.randomUUID();
  const row: any = {};
  if (method !== 'DELETE') {
    for (const c of cols) {
      row[c] = body[c] !== undefined ? body[c] : current ? current[c] : spec[c][1];
      if (!spec[c][0](row[c])) return reply({ error: `Invalid ${c}` }, 400);
    }
    if (table === 'venues' && row.max_prefects < row.min_prefects) return reply({ error: 'Maximum is below minimum' }, 400);
    if (table === 'prefects' && row.section_id
      && !await env.DB.prepare('SELECT 1 FROM sections WHERE id=?').bind(row.section_id).first())
      return reply({ error: 'Invalid section_id' }, 400);
    if (table === 'sections') {
      if (row.head_prefect_id && row.head_prefect_id === row.co_head_prefect_id)
        return reply({ error: 'Choose different prefects for Section Head and Co-head' }, 400);
      for (const field of ['head_prefect_id', 'co_head_prefect_id']) {
        if (!row[field]) continue;
        const prefect = await env.DB.prepare('SELECT section_id,position,active,grade FROM prefects WHERE id=?').bind(row[field]).first();
        if (!prefect || prefect.section_id !== rowId || !prefect.active || prefect.position)
          return reply({ error: 'Section heads must be active prefects assigned to this section' }, 400);
        const alreadyLinked = current?.head_prefect_id === row[field] || current?.co_head_prefect_id === row[field];
        if (!alreadyLinked) {
          const seniority = await env.DB.prepare(`SELECT MAX(grade) AS highest_grade FROM prefects
            WHERE section_id=? AND active=1 AND position IS NULL`).bind(rowId).first();
          if (seniority?.highest_grade !== null && prefect.grade < seniority.highest_grade)
            return reply({ error: 'Choose a prefect at the highest active grade in this section' }, 400);
        }
        if (!alreadyLinked && await env.DB.prepare(`SELECT 1 FROM assignments a
          JOIN allocations al ON al.id=a.allocation_id
          WHERE a.prefect_id=? AND al.status IN ('draft','confirmed') LIMIT 1`).bind(row[field]).first())
          return reply({ error: 'Remove this prefect from active duty-list assignments before making them a Section Head or Co-head' }, 409);
      }
    }
    if (table === 'prefects' && (current?.section_id !== row.section_id || !row.active || row.position)) {
      const leadRole = await env.DB.prepare(
        'SELECT 1 FROM sections WHERE head_prefect_id=? OR co_head_prefect_id=? LIMIT 1'
      ).bind(rowId, rowId).first();
      if (leadRole) return reply({ error: 'Change this prefect’s section head role before moving, deactivating, or promoting them' }, 409);
    }
  }
  const values = cols.map(c => row[c]);
  const batchId = crypto.randomUUID();
  const meta = [batchId, me.id, table, table, rowId];
  const stored = `json_object('id',id,${cols.map(c => `'${c}',${c}`).join(',')}${table === 'prefects' ? ",'created_at',created_at" : ''})`;
  const after = method === 'DELETE' ? null : JSON.stringify({ id: rowId, ...row, ...(current?.created_at && { created_at: current.created_at }) });
  const head = 'INSERT INTO change_events (batch_id,user_id,category,table_name,record_id,before_json,after_json)';
  // "before" is read inside the transaction, so it is what was really there.
  const logExisting = () => env.DB.prepare(`${head} SELECT ?,?,?,?,id,${stored},? FROM ${table} WHERE id=?`).bind(...meta.slice(0, 4), after, rowId);
  const ops =
    method === 'POST' ? [
      env.DB.prepare(`INSERT INTO ${table} (id,${cols}) VALUES (?${',?'.repeat(cols.length)})`).bind(rowId, ...values),
      env.DB.prepare(`${head} VALUES (?,?,?,?,?,NULL,?)`).bind(...meta, after)]
    : method === 'PATCH' ? [logExisting(),
      env.DB.prepare(`UPDATE ${table} SET ${cols.map(c => c + '=?')} WHERE id=?`).bind(...values, rowId)]
    : [logExisting(), env.DB.prepare(`DELETE FROM ${table} WHERE id=?`).bind(rowId)];
  try {
    await env.DB.batch(ops);
  } catch (e) {
    if (/unique constraint/i.test(String(e))) return reply({ error: table === 'prefects' ? 'That Head Board position is already taken' : 'That name is already used' }, 409);
    if (/foreign key constraint/i.test(String(e))) return reply({ error: 'Record is in use, or a linked record does not exist' }, 409);
    throw e;
  }
  return reply({ id: rowId }, method === 'POST' ? 201 : 200);
}
