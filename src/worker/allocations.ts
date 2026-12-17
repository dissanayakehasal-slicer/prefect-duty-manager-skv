import { allocate, validate, eligible, highestGrade, type Assignment } from '../engine/allocate.ts';
import { reply } from './data.ts';

const all = async (env: any, sql: string, ...a: any[]) => (await env.DB.prepare(sql).bind(...a).all()).results as any[];
const HEAD = `INSERT INTO change_events (batch_id,user_id,category,table_name,record_id,before_json,after_json) VALUES (?,?,'allocation',?,?,?,?)`;

async function load(env: any, id: string) {
  const people = await all(env, 'SELECT * FROM prefects');
  const leaders = await all(env, 'SELECT id,name,head_prefect_id,co_head_prefect_id FROM sections');
  const leaderSections = new Map<string, { id: string; name: string; role: string }>();
  for (const section of leaders) {
    if (section.head_prefect_id && !leaderSections.has(section.head_prefect_id))
      leaderSections.set(section.head_prefect_id, { id: section.id, name: section.name, role: 'Section Head' });
    if (section.co_head_prefect_id && !leaderSections.has(section.co_head_prefect_id))
      leaderSections.set(section.co_head_prefect_id, { id: section.id, name: section.name, role: 'Section Co-head' });
  }
  const places = await all(env, 'SELECT v.*, s.name AS section FROM venues v LEFT JOIN sections s ON s.id=v.section_id');
  const prefects = people.map(p => {
    const leader = leaderSections.get(p.id);
    return {
      ...p, name: p.full_name, sectionId: leader?.id ?? p.section_id,
      sectionName: leader?.name ?? null, sectionLeaderRole: leader?.role ?? null,
      active: !!p.active, sectionHead: Boolean(leader)
    };
  });
  const venues = places.map(v => ({ ...v, sectionId: v.section_id, min: v.min_prefects, max: v.max_prefects, active: !!v.active }));
  const assignments: Assignment[] = await all(env,
    'SELECT venue_id AS "venueId", prefect_id AS "prefectId", source FROM assignments WHERE allocation_id=? ORDER BY venue_id, prefect_id', id);
  return { prefects, venues, assignments };
}

function makeSnapshot(al: any, school: any[], prefects: any[], venues: any[], assignments: Assignment[]) {
  const pick = (p: any) => ({ name: p.name, grade: p.grade, gender: p.gender, position: p.position });
  const unfilled_venues = venues.filter(v => v.active).map(v => {
    const assigned = assignments.filter(a => a.venueId === v.id).length;
    return { venue: v.name, section: v.section, minimum: v.min, assigned, missing: Math.max(0, v.min - assigned) };
  }).filter(v => v.missing > 0);
  return {
    name: al.name ?? null,
    academic_year: al.academic_year,
    term: al.term,
    settings: school,
    head_board: prefects.filter(p => p.position && p.active).map(pick),
    section_leaders: prefects.filter(p => p.sectionHead && p.active).map(p => ({
      ...pick(p), section: p.sectionName, role: p.sectionLeaderRole
    })),
    unfilled_venues,
    duties: assignments.map(a => {
      const v = venues.find(x => x.id === a.venueId)!;
      return { venue: v.name, section: v.section, source: a.source, ...pick(prefects.find(x => x.id === a.prefectId)) };
    })
  };
}

export async function allocations(method: string, path: string, body: any, me: any, env: any) {
  const [, id, action] = /^\/api\/allocations(?:\/([\w-]+)(?:\/(preview|apply|assign|confirm|permanent-delete))?)?$/.exec(path) ?? [];
  if (path !== '/api/allocations' && !id) return reply({ error: 'Not found' }, 404);
  if (method !== 'GET' && !['super_admin', 'admin', 'duty_editor'].includes(me.role)) return reply({ error: 'Forbidden' }, 403);
  if (!id) {
    if (method === 'GET') return reply(await all(env, 'SELECT * FROM allocations ORDER BY created_at DESC'));
    const { academic_year: y, term: t } = body;
    if (method !== 'POST' || [y, t].some(v => typeof v !== 'string' || !v.trim() || v.length > 20)
      || (body.name !== undefined && body.name !== null
        && (typeof body.name !== 'string' || body.name.length > 100)))
      return reply({ error: 'Academic year and term are required; list name must be 100 characters or fewer' }, 400);
    const name = typeof body.name === 'string' ? body.name.trim() || null : null;
    const newId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO allocations (id,name,academic_year,term,status,created_by) VALUES (?,?,?,?, 'draft',?)").bind(newId, name, y, t, me.id),
      env.DB.prepare(HEAD).bind(crypto.randomUUID(), me.id, 'allocations', newId, null, JSON.stringify({ name, academic_year: y, term: t }))]);
    return reply({ id: newId }, 201);
  }
  const al = await env.DB.prepare('SELECT * FROM allocations WHERE id=?').bind(id).first();
  if (!al) return reply({ error: 'Not found' }, 404);
  const stale = () => reply({ error: 'Someone else changed this. Reload and try again.' }, 409);
  if (method === 'DELETE' && action === 'permanent-delete') {
    if (Object.keys(body).some(key => key !== 'version') || !Number.isSafeInteger(body.version))
      return reply({ error: 'A valid duty list version is required' }, 400);
    if (body.version !== al.version) return stale();
    const auditResult = JSON.stringify({
      name: al.name ?? null, academic_year: al.academic_year, term: al.term,
      previous_status: al.status, snapshots_deleted: true
    });
    const guardInsert = env.DB.dialect === 'postgres'
      ? `INSERT INTO allocation_purge_guard (allocation_id)
        SELECT ? WHERE EXISTS (SELECT 1 FROM allocations WHERE id=? AND version=?)
        ON CONFLICT(allocation_id) DO NOTHING`
      : `INSERT OR IGNORE INTO allocation_purge_guard (allocation_id)
        SELECT ? WHERE EXISTS (SELECT 1 FROM allocations WHERE id=? AND version=?)`;
    const results = await env.DB.batch([
      env.DB.prepare(`INSERT INTO audit_logs (user_id,action,entity,result)
        SELECT ?,'allocation.permanent_delete',?,?
        WHERE EXISTS (SELECT 1 FROM allocations WHERE id=? AND version=?)`)
        .bind(me.id, id, auditResult, id, al.version),
      env.DB.prepare(guardInsert).bind(id, id, al.version),
      env.DB.prepare(`DELETE FROM assignments WHERE allocation_id=?
        AND EXISTS (SELECT 1 FROM allocations WHERE id=? AND version=?)`).bind(id, id, al.version),
      env.DB.prepare(`DELETE FROM allocation_snapshots WHERE allocation_id=?
        AND EXISTS (SELECT 1 FROM allocations WHERE id=? AND version=?)`).bind(id, id, al.version),
      env.DB.prepare('DELETE FROM allocations WHERE id=? AND version=?').bind(id, al.version),
      env.DB.prepare('DELETE FROM allocation_purge_guard WHERE allocation_id=?').bind(id)
    ]);
    if (!results?.[4]?.meta?.changes) return stale();
    return reply({ ok: true, deleted: true });
  }
  const { prefects, venues, assignments } = await load(env, id);
  if (method === 'GET' && !action) return reply({ ...al, assignments, issues: validate(prefects, venues, assignments) });
  if (method === 'PATCH' && !action) {
    if (al.status !== 'draft')
      return reply({ error: 'Only draft duty list details can be edited; confirmed assignments remain editable' }, 409);
    if (Object.keys(body).some(key => !['name', 'academic_year', 'term', 'version'].includes(key))
      || typeof body.academic_year !== 'string' || !body.academic_year.trim() || body.academic_year.length > 20
      || typeof body.term !== 'string' || !body.term.trim() || body.term.length > 20
      || (body.name !== undefined && body.name !== null
        && (typeof body.name !== 'string' || body.name.length > 100))
      || !Number.isSafeInteger(body.version))
      return reply({ error: 'Academic year, term, and a valid version are required' }, 400);
    if (body.version !== al.version) return stale();
    const name = body.name === undefined ? al.name ?? null : typeof body.name === 'string' ? body.name.trim() || null : null;
    const updated = { ...al, name, academic_year: body.academic_year.trim(), term: body.term.trim(), version: al.version + 1 };
    const batch = `${id}:metadata:${updated.version}`;
    const log = env.DB.prepare(`INSERT INTO change_events
      (batch_id,user_id,category,table_name,record_id,before_json,after_json)
      SELECT ?,?,'allocation','allocations',?,?,?
      WHERE EXISTS (SELECT 1 FROM allocations WHERE id=? AND version=? AND status=?)`)
      .bind(batch, me.id, id, JSON.stringify({ name: al.name ?? null, academic_year: al.academic_year, term: al.term, status: al.status }),
        JSON.stringify({ name: updated.name, academic_year: updated.academic_year, term: updated.term, status: al.status }),
          id, updated.version, al.status);
    const ops = [env.DB.prepare(`UPDATE allocations SET name=?,academic_year=?,term=?,version=version+1
      WHERE id=? AND version=? AND status IN ('draft','confirmed')`).bind(
      updated.name, updated.academic_year, updated.term, id, al.version)];
    ops.push(log);
    const results = await env.DB.batch(ops);
    if (!results?.[0]?.meta?.changes) return stale();
    return reply({ ok: true, version: updated.version });
  }
  if (method === 'DELETE' && !action) {
    if (!['draft', 'confirmed'].includes(al.status))
      return reply({ error: 'This duty list is already archived' }, 409);
    if (Object.keys(body).some(key => key !== 'version') || !Number.isSafeInteger(body.version))
      return reply({ error: 'A valid duty list version is required' }, 400);
    if (body.version !== al.version) return stale();
    const version = al.version + 1;
    const batch = `${id}:archive:${version}`;
    const results = await env.DB.batch([
      env.DB.prepare(`UPDATE allocations SET status='archived',version=version+1
        WHERE id=? AND version=? AND status IN ('draft','confirmed')`).bind(id, al.version),
      env.DB.prepare(`INSERT INTO change_events
        (batch_id,user_id,category,table_name,record_id,before_json,after_json)
        SELECT ?,?,'allocation','allocations',?,?,?
        WHERE EXISTS (SELECT 1 FROM allocations WHERE id=? AND version=? AND status='archived')`)
        .bind(batch, me.id, id, JSON.stringify({ name: al.name ?? null, academic_year: al.academic_year, term: al.term, status: al.status }),
          JSON.stringify({ name: al.name ?? null, academic_year: al.academic_year, term: al.term, status: 'archived' }), id, version)
    ]);
    if (!results?.[0]?.meta?.changes) return stale();
    return reply({ ok: true, archived: true, version });
  }
  if (method !== 'POST' || !action) return reply({ error: 'Not found' }, 404);
  if (!['draft', 'confirmed'].includes(al.status))
    return reply({ error: 'This duty list cannot be changed in its current state' }, 409);
  if (action === 'confirm' && al.status !== 'draft')
    return reply({ error: 'This duty list is already confirmed' }, 409);

  if (action === 'preview' || action === 'apply') {
    if (!['full', 'gaps'].includes(body.mode)) return reply({ error: 'Mode must be full or gaps' }, 400);
  }
  const plan = () => allocate(prefects, venues, assignments, body.mode);
  if (action === 'preview') return reply({ version: al.version, ...plan() });
  if (body.version !== al.version) return stale();

  let add: Assignment[] = [], remove: Assignment[] = [];
  const extra: any[] = [], batch = crypto.randomUUID();
  if (action === 'apply') {
    add = plan().proposed;
    if (JSON.stringify(add) !== JSON.stringify(body.proposed)) return stale(); // save exactly what was previewed
  } else if (action === 'assign') {
    const ids = (x: unknown) => Array.isArray(x) && x.every(i => typeof i === 'string') ? [...new Set(x as string[])] : [];
    const venue = venues.find(v => v.id === body.venueId);
    if (!venue) return reply({ error: 'Unknown venue' }, 400);
    remove = assignments.filter(a => a.venueId === venue.id && ids(body.remove).includes(a.prefectId));
    const rest = assignments.filter(a => !remove.includes(a));
    for (const pid of ids(body.add)) {
      const p = prefects.find(x => x.id === pid);
      if (p?.sectionHead) return reply({ error: 'Section Heads and Co-heads are recorded separately and cannot be assigned to duty venues' }, 400);
      if (!p || !p.active || p.position || !venue.active) return reply({ error: 'Inactive records and Head Board members cannot be assigned' }, 400);
      if (rest.some(a => a.prefectId === pid)) return reply({ error: `${p.name} already has a duty. Remove it first.` }, 409);
      if (!eligible(p, venue, highestGrade(prefects)) && body.override !== true) return reply({ error: `${p.name} is not senior enough`, needsOverride: true }, 409);
      add.push({ venueId: venue.id, prefectId: pid, source: 'manual' });
    }
    if (add.length && rest.filter(a => a.venueId === venue.id).length + add.length > venue.max) return reply({ error: 'Over capacity' }, 409);
    if (!add.length && !remove.length) return reply({ error: 'Nothing to change' }, 400);
  } else {
    const blockingCodes = new Set(['missing_record', 'inactive_prefect', 'leadership', 'section_leader', 'overstaffed', 'duplicate']);
    const blocking = validate(prefects, venues, assignments).filter(i => blockingCodes.has(i.code));
    if (blocking.length) return reply({ error: 'Resolve assignment conflicts before confirming', issues: blocking }, 409);
    const school = await all(env, 'SELECT * FROM settings');
    const snapshot = makeSnapshot(al, school, prefects, venues, assignments);
    extra.push(env.DB.prepare("UPDATE allocations SET status='confirmed' WHERE id=?").bind(id),
      env.DB.prepare('INSERT INTO allocation_snapshots (id,allocation_id,allocation_version,data_json,created_by) VALUES (?,?,?,?,?)')
        .bind(crypto.randomUUID(), id, al.version + 1, JSON.stringify(snapshot), me.id),
      env.DB.prepare(HEAD).bind(batch, me.id, 'allocations', id, '{"status":"draft"}', '{"status":"confirmed"}'));
  }

  if (al.status === 'confirmed') {
    const updatedAssignments = assignments.filter(a => !remove.includes(a)).concat(add);
    const school = await all(env, 'SELECT * FROM settings');
    const snapshot = makeSnapshot(al, school, prefects, venues, updatedAssignments);
    extra.push(env.DB.prepare(
      'INSERT INTO allocation_snapshots (id,allocation_id,allocation_version,data_json,created_by) VALUES (?,?,?,?,?)'
    ).bind(crypto.randomUUID(), id, al.version + 1, JSON.stringify(snapshot), me.id));
  }

  const log = (a: Assignment, gone: boolean) => env.DB.prepare(HEAD).bind(batch, me.id, 'assignments', `${id}:${a.venueId}:${a.prefectId}`,
    gone ? JSON.stringify(a) : null, gone ? null : JSON.stringify(a));
  try {
    await env.DB.batch([
      env.DB.prepare("UPDATE allocations SET version=CASE WHEN version=? AND status IN ('draft','confirmed') THEN version+1 END WHERE id=?").bind(al.version, id),
      ...remove.flatMap(a => [env.DB.prepare('DELETE FROM assignments WHERE allocation_id=? AND venue_id=? AND prefect_id=?').bind(id, a.venueId, a.prefectId), log(a, true)]),
      ...add.flatMap(a => [env.DB.prepare('INSERT INTO assignments VALUES (?,?,?,?)').bind(id, a.venueId, a.prefectId, a.source), log(a, false)]),
      ...extra]);
  } catch (e) {
    if (/not[\s-]null constraint/i.test(String(e))) return stale();
    throw e;
  }
  return reply({ ok: true, version: al.version + 1 });
}
