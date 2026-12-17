import { reply } from './data.ts';

const writableTables: Record<string, string[]> = {
  prefects: ['id', 'full_name', 'grade', 'gender', 'section_id', 'position', 'active', 'created_at'],
  venues: ['id', 'name', 'section_id', 'grade', 'min_prefects', 'max_prefects', 'active'],
  sections: ['id', 'name', 'head_prefect_id', 'co_head_prefect_id'],
  allocations: ['id', 'name', 'academic_year', 'term', 'status', 'version', 'created_by', 'created_at'],
  assets: ['id', 'r2_key', 'mime'],
  settings: ['key', 'value']
};
const isAdmin = (role: string) => role === 'admin' || role === 'super_admin';
const parse = (value: string | null) => value === null ? null : JSON.parse(value);
const readAll = async (env: any, sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql).bind(...args).all()).results as any[];
const maxSeq = async (env: any) =>
  Number((await env.DB.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM change_events').first()).seq);

function currentFields(table: string, value: any) {
  if (table !== 'prefects' || !value || typeof value !== 'object') return value;
  const allowed = new Set(writableTables.prefects);
  return Object.fromEntries(Object.entries(value).filter(([field]) => allowed.has(field)));
}

function visibleEventState(table: string, value: string | null) {
  const state = currentFields(table, parse(value));
  return state === null ? null : JSON.stringify(state);
}

function stateCheck(event: any, expected: any): { sql: string; args: unknown[] } {
  const { table_name: table, record_id: id } = event;
  if (table === 'assignments') {
    const [allocationId, venueId, prefectId] = id.split(':');
    if (!allocationId || !venueId || !prefectId) throw new Error('Invalid assignment history record');
    if (expected === null) return {
      sql: 'NOT EXISTS (SELECT 1 FROM assignments WHERE allocation_id=? AND venue_id=? AND prefect_id=?)',
      args: [allocationId, venueId, prefectId]
    };
    return {
      sql: 'EXISTS (SELECT 1 FROM assignments WHERE allocation_id=? AND venue_id=? AND prefect_id=? AND source IS ?)',
      args: [allocationId, venueId, prefectId, expected.source]
    };
  }
  const columns = writableTables[table];
  if (!columns) throw new Error(`Unsupported history table: ${table}`);
  if (table === 'settings') {
    if (expected === null) return { sql: 'NOT EXISTS (SELECT 1 FROM settings WHERE key=?)', args: [id] };
    return { sql: 'EXISTS (SELECT 1 FROM settings WHERE key=? AND value IS ?)', args: [id, expected.value] };
  }
  if (expected === null) return { sql: `NOT EXISTS (SELECT 1 FROM ${table} WHERE id=?)`, args: [id] };
  const fields = Object.keys(expected).filter(key => columns.includes(key) && key !== 'id');
  return {
    sql: `EXISTS (SELECT 1 FROM ${table} WHERE id=?${fields.map(key => ` AND ${key} IS ?`).join('')})`,
    args: [id, ...fields.map(key => expected[key])]
  };
}

function guard(events: any[], version: number, postgres: boolean) {
  const seen = new Set<string>();
  const latest = events.filter(event => {
    const key = `${event.table_name}:${event.record_id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const expected = latest.map(event => {
    const state = currentFields(event.table_name, parse(event.after_json));
    if (event.table_name !== 'assignments') return { table: event.table_name, id: event.record_id, state };
    const [allocationId, venueId, prefectId] = event.record_id.split(':');
    if (!allocationId || !venueId || !prefectId) throw new Error('Invalid assignment history record');
    return { table: event.table_name, id: event.record_id, allocationId, venueId, prefectId, state };
  });
  if (postgres) {
    const checks = Object.entries({ ...writableTables, assignments: ['source'] }).map(([table]) => {
      const where = table === 'assignments'
        ? `r.allocation_id=e.value->>'allocationId' AND r.venue_id=e.value->>'venueId' AND r.prefect_id=e.value->>'prefectId'`
        : table === 'settings' ? `r.key=e.value->>'id'` : `r.id=e.value->>'id'`;
      return `(e.value->>'table'='${table}' AND (
        ((e.value->'state')='null'::jsonb AND EXISTS (SELECT 1 FROM ${table} r WHERE ${where}))
        OR ((e.value->'state')!='null'::jsonb AND NOT EXISTS
          (SELECT 1 FROM ${table} r WHERE ${where} AND to_jsonb(r) @> (e.value->'state')))
      ))`;
    }).join(' OR ');
    return {
      sql: `WITH expected AS (SELECT value FROM jsonb_array_elements(?::jsonb))
        INSERT INTO history_guard(ok)
        SELECT CASE WHEN (SELECT COALESCE(MAX(seq),0) FROM change_events)=?
        AND NOT EXISTS (SELECT 1 FROM expected e WHERE ${checks}) THEN 1 ELSE 0 END`,
      args: [JSON.stringify(expected), version]
    };
  }
  const checks = Object.entries({ ...writableTables, assignments: ['source'] }).map(([table, columns]) => {
    const where = table === 'assignments'
      ? "r.allocation_id=json_extract(e.value,'$.allocationId') AND r.venue_id=json_extract(e.value,'$.venueId') AND r.prefect_id=json_extract(e.value,'$.prefectId')"
      : table === 'settings' ? "r.key=json_extract(e.value,'$.id')" : "r.id=json_extract(e.value,'$.id')";
    const compares = table === 'assignments'
      ? "r.source IS json_extract(e.value,'$.state.source')"
      : table === 'settings' ? "r.value IS json_extract(e.value,'$.state.value')"
        : columns.filter(column => column !== 'id' && column !== 'key').map(column =>
          `(json_type(e.value,'$.state.${column}') IS NULL OR r.${column} IS json_extract(e.value,'$.state.${column}'))`).join(' AND ');
    return `(json_extract(e.value,'$.table')='${table}' AND (
      (json_type(e.value,'$.state')='null' AND EXISTS (SELECT 1 FROM ${table} r WHERE ${where}))
      OR (json_type(e.value,'$.state')!='null' AND NOT EXISTS
        (SELECT 1 FROM ${table} r WHERE ${where} AND ${compares}))
    ))`;
  }).join(' OR ');
  return {
    sql: `INSERT INTO history_guard(ok)
      SELECT CASE WHEN (SELECT COALESCE(MAX(seq),0) FROM change_events)=?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) e WHERE ${checks})
      THEN 1 ELSE 0 END`,
    args: [version, JSON.stringify(expected)]
  };
}

function eventKind(event: any) {
  const target = parse(event.before_json), current = parse(event.after_json);
  if (event.table_name === 'assignments' || event.table_name === 'settings') return target === null ? 'delete' : 'upsert';
  return target === null ? 'delete' : current === null ? 'insert' : 'update';
}

function targetFields(event: any) {
  const target = parse(event.before_json), columns = writableTables[event.table_name] ?? [];
  return target === null ? [] : Object.keys(target).filter(key => columns.includes(key) && key !== 'id');
}

function mutateGroup(events: any[]) {
  const first = events[0], table = first.table_name, kind = eventKind(first);
  const ids = events.map(event => event.record_id);
  if (table === 'assignments') {
    const keys = events.map(event => event.record_id.split(':'));
    if (kind === 'delete') return {
      sql: `DELETE FROM assignments WHERE ${keys.map(() =>
        '(allocation_id=? AND venue_id=? AND prefect_id=?)').join(' OR ')}`,
      args: keys.flat()
    };
    const values = events.map((event, i) => [...keys[i], parse(event.before_json).source]);
    return {
      sql: `INSERT INTO assignments (allocation_id,venue_id,prefect_id,source) VALUES ${
        values.map(() => '(?,?,?,?)').join(',')} ON CONFLICT(allocation_id,venue_id,prefect_id) DO UPDATE SET source=excluded.source`,
      args: values.flat()
    };
  }
  if (table === 'settings') {
    if (kind === 'delete') return {
      sql: `DELETE FROM settings WHERE key IN (${ids.map(() => '?').join(',')})`,
      args: ids
    };
    return {
      sql: `INSERT INTO settings (key,value) VALUES ${events.map(() => '(?,?)').join(',')}
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
      args: events.flatMap(event => [event.record_id, parse(event.before_json).value])
    };
  }
  if (kind === 'delete') return {
    sql: `DELETE FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')})`,
    args: ids
  };
  const fields = targetFields(first);
  if (kind === 'insert') {
    const insertFields = ['id', ...fields];
    return {
      sql: `INSERT INTO ${table} (${insertFields.join(',')}) VALUES ${
        events.map(() => `(${insertFields.map(() => '?').join(',')})`).join(',')}`,
      args: events.flatMap(event => {
        const target = parse(event.before_json);
        return [event.record_id, ...fields.map(field => target[field])];
      })
    };
  }
  if (!fields.length) throw new Error('History event has no restorable fields');
  return {
    sql: `UPDATE ${table} SET ${fields.map(field =>
      `${field}=CASE id ${events.map(() => 'WHEN ? THEN ?').join(' ')} ELSE ${field} END`).join(',')}
      WHERE id IN (${ids.map(() => '?').join(',')})`,
    args: [...fields.flatMap(field => events.flatMap(event => [event.record_id, parse(event.before_json)[field]])), ...ids]
  };
}

function groupEvents(events: any[], index: number) {
  const first = events[index], kind = eventKind(first), fields = targetFields(first).join(',');
  const group = [first], seenIds = new Set([first.record_id]);
  for (let cursor = index + 1; cursor < events.length && group.length < 5; cursor++) {
    const next = events[cursor];
    if (next.table_name !== first.table_name || eventKind(next) !== kind
      || targetFields(next).join(',') !== fields || seenIds.has(next.record_id)) break;
    group.push(next);
    seenIds.add(next.record_id);
  }
  return group;
}

async function applyEvents(events: any[], action: 'undo' | 'redo' | 'rewind', version: number, me: any, env: any, revertId: string) {
  if (!events.length || events.length > 1000) return reply({ error: 'History action must contain 1 to 1000 changes' }, 400);
  const check = guard(events, version, env.DB.dialect === 'postgres');
  const batchId = crypto.randomUUID();
  const ops: any[] = [env.DB.prepare(check.sql).bind(...check.args)];
  for (let index = 0; index < events.length;) {
    const group = groupEvents(events, index), mutation = mutateGroup(group);
    ops.push(env.DB.prepare(mutation.sql).bind(...mutation.args));
    index += group.length;
  }
  for (let offset = 0; offset < events.length; offset += 10) {
    const group = events.slice(offset, offset + 10);
    ops.push(env.DB.prepare(`INSERT INTO change_events
      (batch_id,user_id,category,table_name,record_id,before_json,after_json,reverts_batch)
      VALUES ${group.map(() => '(?,?,?,?,?,?,?,?)').join(',')}`).bind(...group.flatMap(event =>
      [batchId, me.id, action, event.table_name, event.record_id, event.after_json, event.before_json, revertId])));
  }
  ops.push(env.DB.prepare('DELETE FROM history_guard'));
  try {
    await env.DB.batch(ops);
  } catch (e) {
    if (/CHECK constraint failed: ok|history_guard.*check constraint|violates check constraint/i.test(String(e)))
      return reply({ error: 'History changed or records no longer match. Reload the preview.' }, 409);
    if (/UNIQUE|FOREIGN KEY|NOT NULL|not-null constraint/i.test(String(e)))
      return reply({ error: 'Cannot restore these records because they conflict with current data' }, 409);
    throw e;
  }
  return reply({ ok: true, batchId });
}

async function batchEvents(env: any, batchId: string) {
  return readAll(env, 'SELECT * FROM change_events WHERE batch_id=? ORDER BY seq', batchId);
}

async function matchesCurrent(env: any, event: any) {
  const check = stateCheck(event, parse(event.after_json));
  const result = await env.DB.prepare(`SELECT (${check.sql}) AS matches`).bind(...check.args).first();
  return Boolean(result?.matches);
}

async function prepareUndo(batchId: string, env: any) {
  const rows = await batchEvents(env, batchId);
  if (!rows.length || rows.some(row => ['undo', 'redo', 'rewind'].includes(row.category))) return null;
  const latest = await env.DB.prepare('SELECT category FROM change_events WHERE reverts_batch=? ORDER BY seq DESC LIMIT 1').bind(batchId).first();
  if (latest?.category === 'undo') return null;
  return { events: [...rows].reverse(), version: await maxSeq(env) };
}

async function prepareRedo(batchId: string, env: any) {
  const latest = await env.DB.prepare('SELECT batch_id,category FROM change_events WHERE reverts_batch=? ORDER BY seq DESC LIMIT 1').bind(batchId).first();
  if (latest?.category !== 'undo') return null;
  return { events: [...await batchEvents(env, latest.batch_id)].reverse(), version: await maxSeq(env) };
}

export async function history(method: string, url: URL, body: any, me: any, env: any) {
  if (!isAdmin(me.role)) return reply({ error: 'Forbidden' }, 403);
  const path = url.pathname;
  if (method === 'GET' && path === '/api/history') {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    const rawBefore = url.searchParams.get('before');
    const parsedBefore = rawBefore === null ? null : Number(rawBefore);
    const before = parsedBefore !== null && Number.isSafeInteger(parsedBefore)
      && parsedBefore > 0 && parsedBefore <= 2_147_483_647
      ? parsedBefore : null;
    const beforeFilter = before === null ? '' : 'WHERE e.seq < ?';
    const queryArgs = before === null ? [limit] : [before, limit];
    const events = await readAll(env, `SELECT e.*,u.username,
      (SELECT r.category FROM change_events r WHERE r.reverts_batch=e.batch_id ORDER BY r.seq DESC LIMIT 1) AS history_action
      FROM change_events e
      LEFT JOIN users u ON u.id=e.user_id ${beforeFilter} ORDER BY e.seq DESC LIMIT ?`, ...queryArgs);
    return reply(events.map(event => event.table_name === 'prefects' ? {
      ...event,
      before_json: visibleEventState(event.table_name, event.before_json),
      after_json: visibleEventState(event.table_name, event.after_json)
    } : event));
  }
  if (method === 'GET' && path === '/api/history/audit') {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    return reply(await readAll(env, `SELECT a.*,u.username FROM audit_logs a
      LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT ?`, limit));
  }
  const undo = /^\/api\/history\/undo\/([\w-]+)(\/preview)?$/.exec(path);
  if (undo) {
    const prepared = await prepareUndo(undo[1], env);
    if (!prepared) return reply({ error: 'This batch cannot be undone' }, 409);
    if (method === 'GET' && undo[2]) return reply({ version: prepared.version,
      changes: prepared.events.map(e => ({ table: e.table_name, id: e.record_id,
        before: currentFields(e.table_name, parse(e.after_json)), after: currentFields(e.table_name, parse(e.before_json)) })) });
    if (method === 'POST' && !undo[2]) {
      if (body.version !== prepared.version) return reply({ error: 'History changed. Reload the preview.' }, 409);
      return applyEvents(prepared.events, 'undo', prepared.version, me, env, undo[1]);
    }
  }
  const redo = /^\/api\/history\/redo\/([\w-]+)(\/preview)?$/.exec(path);
  if (redo) {
    const prepared = await prepareRedo(redo[1], env);
    if (!prepared) return reply({ error: 'This batch cannot be redone' }, 409);
    if (method === 'GET' && redo[2]) return reply({ version: prepared.version,
      changes: prepared.events.map(e => ({ table: e.table_name, id: e.record_id,
        before: currentFields(e.table_name, parse(e.after_json)), after: currentFields(e.table_name, parse(e.before_json)) })) });
    if (method === 'POST' && !redo[2]) {
      if (body.version !== prepared.version) return reply({ error: 'History changed. Reload the preview.' }, 409);
      return applyEvents(prepared.events, 'redo', prepared.version, me, env, redo[1]);
    }
  }
  if (method === 'GET' && path === '/api/history/rewind/preview') {
    const seq = Number(url.searchParams.get('before'));
    if (!Number.isSafeInteger(seq) || seq < 0) return reply({ error: 'A valid before sequence is required' }, 400);
    const events = await readAll(env, 'SELECT * FROM change_events WHERE seq>? ORDER BY seq DESC', seq);
    if (!events.length) return reply({ error: 'No changes after that point' }, 404);
    const latestByRecord = new Set<string>();
    const checks: any[] = [];
    for (const e of events) {
      const key = `${e.table_name}:${e.record_id}`;
      if (!latestByRecord.has(key)) { latestByRecord.add(key); checks.push(e); }
    }
    return reply({ before: seq, version: await maxSeq(env), changes: events.length,
      conflicts: (await Promise.all(checks.map(async e => await matchesCurrent(env, e) ? null : ({ table: e.table_name, id: e.record_id }))))
        .filter(Boolean) });
  }
  if (method === 'POST' && path === '/api/history/rewind') {
    const seq = Number(body.before);
    if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(body.version))
      return reply({ error: 'A valid before sequence and preview version are required' }, 400);
    const events = await readAll(env, 'SELECT * FROM change_events WHERE seq>? ORDER BY seq DESC', seq);
    if (!events.length) return reply({ error: 'No changes after that point' }, 404);
    return applyEvents(events, 'rewind', body.version, me, env, String(seq));
  }
  return reply({ error: 'Not found' }, 404);
}
