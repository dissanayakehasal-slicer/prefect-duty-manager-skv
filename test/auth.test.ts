import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/worker/index.ts';

const db = new DatabaseSync(':memory:');
for (const file of readdirSync('migrations').sort()) db.exec(readFileSync(`migrations/${file}`, 'utf8'));
const stmt = (sql: string, a: any[] = []): any => ({
  bind: (...x: any[]) => stmt(sql, x),
  run: async () => db.prepare(sql).run(...a),
  first: async () => db.prepare(sql).get(...a) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...a) })
});
const batch = async (ops: any[]) => {
  db.exec('BEGIN');
  try { for (const o of ops) await o.run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
};
const env = { DB: { prepare: stmt, batch }, SETUP_TOKEN: 't' };
const call = (method: string, path: string, body?: object, headers: object = {}) =>
  worker.fetch(new Request('https://x.test' + path, { method, body: body && JSON.stringify(body), headers: { origin: 'https://x.test', ...headers } }), env);
const callRaw = (method: string, path: string, body: string, headers: object = {}) =>
  worker.fetch(new Request('https://x.test' + path, { method, body, headers: { origin: 'https://x.test', ...headers } }), env);
const login = async (username: string, password = 'correct-horse-1') =>
  ({ cookie: (await call('POST', '/api/login', { username, password })).headers.get('set-cookie')!.split(';')[0] });

test('setup, roles, disable and rate limit', async () => {
  assert.equal((await call('GET', '/api/health')).status, 200);
  const su = { username: 'root', password: 'correct-horse-1' };
  assert.equal((await call('POST', '/api/setup', su)).status, 403);
  assert.equal((await call('POST', '/api/setup', su, { 'x-setup-token': 't' })).status, 201);
  assert.equal((await call('POST', '/api/setup', su, { 'x-setup-token': 't' })).status, 409);
  const root = await login('ROOT');
  assert.equal((await call('POST', '/api/users', { username: 'ROOT', password: su.password, role: 'visitor' }, root)).status, 409);
  const ids: Record<string, string> = {};
  for (const role of ['admin', 'duty_editor', 'visitor'])
    ids[role] = ((await (await call('POST', '/api/users', { username: role, password: su.password, role }, root)).json()) as any).id;
  assert.equal((await call('PATCH', '/api/me', { username: 'hasal', current: 'incorrect-password' }, root)).status, 400);
  assert.equal((await call('PATCH', '/api/me', { username: 'ADMIN', current: su.password }, root)).status, 409);
  assert.equal((await call('PATCH', '/api/me', { username: 'invalid username', current: su.password }, root)).status, 400);
  const renamed: any = await (await call('PATCH', '/api/me', { username: 'hasal', current: su.password }, root)).json();
  assert.equal(renamed.username, 'hasal');
  assert.equal(((await (await call('GET', '/api/me', undefined, root)).json()) as any).username, 'hasal');
  assert.equal((await call('POST', '/api/login', { username: 'hasal', password: su.password })).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='account.username.change'").get()!.n, 1);
  for (const role of Object.keys(ids)) {
    const c = await login(role);
    assert.equal((await call('GET', '/api/prefects', undefined, c)).status, 200);
    assert.equal((await call('GET', '/api/users', undefined, c)).status, 403);
  }
  const admin = await login('admin');
  const venue = { name: '6C', grade: 6, min_prefects: 1, max_prefects: 2 };
  assert.equal((await call('POST', '/api/venues', venue, await login('visitor'))).status, 403);
  assert.equal((await callRaw('POST', '/api/venues', '{', admin)).status, 400);
  assert.equal((await call('POST', '/api/venues', { ...venue, typo: true }, admin)).status, 400);
  assert.equal((await call('POST', '/api/venues', { ...venue, max_prefects: 0 }, admin)).status, 400);
  const made: any = await (await call('POST', '/api/venues', venue, admin)).json();
  assert.equal((await call('POST', '/api/venues', venue, admin)).status, 409);
  assert.equal((await call('PATCH', `/api/venues/${made.id}`, {}, admin)).status, 400);
  assert.equal((await call('PATCH', `/api/venues/${made.id}`, { max_prefects: 3 }, admin)).status, 200);
  assert.equal((await callRaw('DELETE', `/api/venues/${made.id}`, '', admin)).status, 200);
  const log: any[] = db.prepare('SELECT before_json, after_json FROM change_events ORDER BY seq').all();
  assert.equal(log.length, 3);
  assert.equal(JSON.parse(log[1].before_json).max_prefects, 2);
  assert.equal(log[2].after_json, null);
  await call('PATCH', `/api/users/${ids.admin}`, { active: false }, root);
  assert.equal((await call('GET', '/api/me', undefined, admin)).status, 401);
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await call('POST', '/api/login', { username: 'root', password: 'wrong' })).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
  assert.equal((await callRaw('POST', '/api/logout', '', root)).status, 200);
});
