import { hashPassword, verifyPassword, randomHex, sha256 } from './auth.ts';
import { writeData } from './data.ts';
import { settings, importCsv, exportCsv, importXlsx, exportXlsx, exportTemplateXlsx } from './school.ts';
import { allocations } from './allocations.ts';
import { history } from './history.ts';
import { exportDutyPdf, uploadLogo } from './pdf.ts';
export type Env = { DB: any; SETUP_TOKEN?: string; R2?: any; ASSETS?: any };
type User = { id: string; username: string; role: string };

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const cookie = (v: string, age: number) => `sid=${v}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${age}`;
const audit = (env: Env, user: string | null, action: string, entity: string, result: string) =>
  env.DB.prepare('INSERT INTO audit_logs (user_id, action, entity, result) VALUES (?,?,?,?)').bind(user, action, entity, result).run();
const validName = (s: unknown) => typeof s === 'string' && /^[\w.-]{3,40}$/.test(s);
const validPw = (s: unknown) => typeof s === 'string' && s.length >= 10 && s.length <= 128;
const withoutLegacyPrefectSection = (record: any) => Object.fromEntries(
  Object.entries(record).filter(([field]) => field !== 'section_id')
);
const newUser = async (env: Env, name: string, pw: string, role: string) => {
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?,?,?,?)').bind(id, name, await hashPassword(pw), role).run();
  return id;
};

async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url), route = `${req.method} ${url.pathname}`;
  if (req.method !== 'GET' && req.headers.get('origin') !== url.origin) return json({ error: 'Bad origin' }, 403);
  let body: any = {};
  if (req.method !== 'GET' && req.body !== null) {
    const raw = await req.text();
    if (raw.trim()) {
      try {
        body = JSON.parse(raw);
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body))
        return json({ error: 'Expected a JSON object' }, 400);
    }
  }

  if (route === 'GET /api/health') {
    await env.DB.prepare('SELECT 1 AS ok').first();
    return json({ ok: true, database: 'connected', storage: env.R2 ? 'configured' : 'unconfigured' });
  }
  if (route === 'POST /api/setup') {
    if (!env.SETUP_TOKEN || req.headers.get('x-setup-token') !== env.SETUP_TOKEN) return json({ error: 'Forbidden' }, 403);
    if (await env.DB.prepare("SELECT 1 FROM users WHERE role='super_admin'").first()) return json({ error: 'Already set up' }, 409);
    if (!validName(body.username) || !validPw(body.password)) return json({ error: 'Invalid username or password (10+ characters)' }, 400);
    const id = await newUser(env, body.username, body.password, 'super_admin');
    await audit(env, id, 'setup', id, 'ok');
    return json({ ok: true }, 201);
  }

  if (route === 'POST /api/login') {
    const { username, password } = body;
    if (!validName(username) || typeof password !== 'string' || password.length > 128) return json({ error: 'Invalid login' }, 401);
    const key = `${req.headers.get('cf-connecting-ip') ?? 'local'}:${username.toLowerCase()}`;
    // Record the attempt first so parallel requests cannot slip past the limit.
    await env.DB.prepare('INSERT INTO login_attempts (key) VALUES (?)').bind(key).run();
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE key=? AND at > datetime('now','-15 minutes')").bind(key).first();
    if (n > 5) return json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);
    const u = await env.DB.prepare('SELECT * FROM users WHERE lower(username)=lower(?) AND active=1').bind(username).first();
    if (!u || !(await verifyPassword(password, u.password_hash))) {
      await audit(env, u?.id ?? null, 'login', username, 'failed');
      return json({ error: 'Invalid login' }, 401);
    }
    const token = randomHex();
    await env.DB.prepare('DELETE FROM login_attempts WHERE key=?').bind(key).run();
    await env.DB.prepare("INSERT INTO sessions VALUES (?,?,datetime('now','+8 hours'))").bind(await sha256(token), u.id).run();
    await audit(env, u.id, 'login', u.id, 'ok');
    return json({ username: u.username, role: u.role }, 200, { 'set-cookie': cookie(token, 28800) });
  }

  const token = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.get('cookie') ?? '')?.[1];
  const me: User | null = token ? await env.DB.prepare(
    "SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at > datetime('now') AND u.active=1"
  ).bind(await sha256(token)).first() : null;
  if (!me) return json({ error: 'Not signed in' }, 401);

  if (route === 'GET /api/me') return json(me);
  if (route === 'PATCH /api/me') {
    if (Object.keys(body).some(key => !['username', 'current'].includes(key))
      || !validName(body.username) || typeof body.current !== 'string' || body.current.length > 128)
      return json({ error: 'Provide a valid username and your current password' }, 400);
    if (body.username === me.username) return json({ error: 'Username is unchanged' }, 400);
    const account = await env.DB.prepare('SELECT password_hash FROM users WHERE id=? AND active=1').bind(me.id).first();
    if (!account || !(await verifyPassword(body.current, account.password_hash)))
      return json({ error: 'Current password is incorrect' }, 400);
    if (await env.DB.prepare('SELECT 1 FROM users WHERE lower(username)=lower(?) AND id!=?').bind(body.username, me.id).first())
      return json({ error: 'Username is already used' }, 409);
    try {
      await env.DB.batch([
        env.DB.prepare('UPDATE users SET username=? WHERE id=?').bind(body.username, me.id),
        env.DB.prepare("INSERT INTO audit_logs (user_id,action,entity,result) VALUES (?,'account.username.change',?,'ok')")
          .bind(me.id, me.id)
      ]);
    } catch (error) {
      if (/unique|duplicate key/i.test(String(error))) return json({ error: 'Username is already used' }, 409);
      throw error;
    }
    return json({ username: body.username });
  }
  if (route === 'POST /api/logout') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256(token!)).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
  }
  if (route === 'POST /api/password') {
    const u = await env.DB.prepare('SELECT password_hash FROM users WHERE id=?').bind(me.id).first();
    if (typeof body.current !== 'string' || body.current.length > 128 || !validPw(body.password) || !(await verifyPassword(body.current, u.password_hash)))
      return json({ error: 'Check your current password; the new one needs 10+ characters' }, 400);
    await env.DB.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(await hashPassword(body.password), me.id).run();
    await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(me.id).run();
    await audit(env, me.id, 'password.change', me.id, 'ok');
    return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
  }
  if (url.pathname === '/api/settings') return settings(req.method, body, me, env);
  if (route === 'POST /api/assets/logo') return uploadLogo(req, body, me, env);
  const pdf = /^GET \/api\/allocations\/([\w-]+)\/export\.pdf$/.exec(route);
  if (pdf) return exportDutyPdf(pdf[1], me, env);
  const savedDuty = /^GET \/api\/allocations\/([\w-]+)\/(snapshot|export\.csv)$/.exec(route);
  if (savedDuty) {
    const saved = await env.DB.prepare(
      'SELECT data_json FROM allocation_snapshots WHERE allocation_id=? ORDER BY allocation_version DESC,created_at DESC LIMIT 1'
    ).bind(savedDuty[1]).first();
    if (!saved) return json({ error: 'Confirmed duty snapshot not found' }, 404);
    const snapshot = JSON.parse(saved.data_json);
    if (savedDuty[2] === 'snapshot') return json({
      ...snapshot,
      head_board: (snapshot.head_board ?? []).map(withoutLegacyPrefectSection),
      duties: (snapshot.duties ?? []).map(withoutLegacyPrefectSection)
    });
    const columns = ['category', 'section', 'venue', 'name', 'grade', 'gender', 'position', 'source'];
    const rows = [
      ...(snapshot.head_board ?? []).map((p: any) => ['Head Board', '', '', p.name, p.grade, p.gender ?? '', p.position, '']),
      ...(snapshot.duties ?? []).map((p: any) => ['Duty', p.section ?? '', p.venue, p.name, p.grade, p.gender ?? '', p.position, p.source])
    ];
    const cell = (value: unknown) => `"${String(value ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    const csv = [columns.join(','), ...rows.map((row: unknown[]) => row.map(cell).join(','))].join('\r\n');
    return new Response('\uFEFF' + csv, { headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="duty-list-${savedDuty[1]}.csv"`,
      'cache-control': 'no-store'
    } });
  }
  const template = /^GET \/api\/templates\/(prefects|venues)\.xlsx$/.exec(route);
  if (template) return exportTemplateXlsx(template[1], me);
  if (url.pathname === '/api/history' || url.pathname.startsWith('/api/history/'))
    return history(req.method, url, body, me, env);
  const io = /^(POST \/api\/import|GET \/api\/export)\/(prefects|venues)(\.xlsx)?$/.exec(route);
  if (io) {
    const excel = Boolean(io[3]) || body.xlsx !== undefined;
    if (excel && body.csv !== undefined) return json({ error: 'Send CSV or Excel, not both' }, 400);
    if (io[1].startsWith('POST')) return excel ? importXlsx(io[2], body, me, env) : importCsv(io[2], body, me, env);
    return excel ? exportXlsx(io[2], me, env) : exportCsv(io[2], me, env);
  }
  if (req.method !== 'GET' && /^\/api\/(prefects|venues|sections)\b/.test(url.pathname)) return writeData(req.method, url.pathname, body, me, env);
  const list = /^GET \/api\/(prefects|venues|sections)$/.exec(route)?.[1]; // every role may read
  if (list === 'prefects')
    return json((await env.DB.prepare(`SELECT p.id,p.full_name,p.grade,p.gender,p.class,p.position,p.active,p.created_at,
      CASE WHEN p.active=1 AND p.position IS NULL
        AND NOT EXISTS (SELECT 1 FROM assignments a JOIN allocations al ON al.id=a.allocation_id
          WHERE a.prefect_id=p.id AND al.status IN ('draft','confirmed'))
        AND NOT EXISTS (SELECT 1 FROM sections s
          WHERE s.head_prefect_id=p.id OR s.co_head_prefect_id=p.id)
        THEN 1 ELSE 0 END AS available_for_section_lead
      FROM prefects p ORDER BY p.full_name`).all()).results);
  if (list === 'sections')
    return json((await env.DB.prepare(`SELECT s.id,s.name,s.head_prefect_id,s.co_head_prefect_id,
      h.full_name AS head,c.full_name AS co_head
      FROM sections s
      LEFT JOIN prefects h ON h.id=s.head_prefect_id
      LEFT JOIN prefects c ON c.id=s.co_head_prefect_id
      ORDER BY s.name`).all()).results);
  if (list) return json((await env.DB.prepare(`SELECT * FROM ${list}`).all()).results);

  if (url.pathname.startsWith('/api/allocations')) return allocations(req.method, url.pathname, body, me, env);

  // Administrator accounts: Super Admin only.
  const target = /^\/api\/users(?:\/([\w-]+))?$/.exec(url.pathname);
  if (target) {
    if (me.role !== 'super_admin') { await audit(env, me.id, route, 'users', 'denied'); return json({ error: 'Forbidden' }, 403); }
    const id = target[1];
    if (route === 'GET /api/users') return json((await env.DB.prepare('SELECT id, username, role, active FROM users').all()).results);
    if (route === 'POST /api/users') {
      if (!validName(body.username) || !validPw(body.password) || !['admin', 'duty_editor', 'visitor'].includes(body.role))
        return json({ error: 'Invalid user details' }, 400);
      if (await env.DB.prepare('SELECT 1 FROM users WHERE lower(username)=lower(?)').bind(body.username).first()) return json({ error: 'Username taken' }, 409);
      const created = await newUser(env, body.username, body.password, body.role);
      await audit(env, me.id, 'user.create', created, 'ok');
      return json({ id: created }, 201);
    }
    if (req.method === 'PATCH' && id) {
      if (!(await env.DB.prepare("SELECT 1 FROM users WHERE id=? AND role!='super_admin'").bind(id).first())) return json({ error: 'Not found' }, 404);
      if (body.password !== undefined) {
        if (!validPw(body.password)) return json({ error: 'Password needs 10+ characters' }, 400);
        await env.DB.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(await hashPassword(body.password), id).run();
      }
      if (typeof body.active === 'boolean') await env.DB.prepare('UPDATE users SET active=? WHERE id=?').bind(body.active ? 1 : 0, id).run();
      await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(id).run();
      await audit(env, me.id, 'user.update', id, 'ok');
      return json({ ok: true });
    }
  }
  return json({ error: 'Not found' }, 404);
}

export default {
  fetch: (req: Request, env: Env) => {
    if (!new URL(req.url).pathname.startsWith('/api/'))
      return env.ASSETS ? env.ASSETS.fetch(req) : json({ error: 'Not found' }, 404);
    return handle(req, env).catch(e => {
      console.error(e);
      return json({ error: 'Server error' }, 500);
    });
  }
};
