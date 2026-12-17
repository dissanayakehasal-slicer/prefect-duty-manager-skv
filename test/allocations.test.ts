import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { allocations } from '../src/worker/allocations.ts';

const db = new DatabaseSync(':memory:');
for (const f of readdirSync('migrations').sort()) db.exec(readFileSync('migrations/' + f, 'utf8'));
const stmt = (sql: string, a: any[] = []): any => ({ bind: (...x: any[]) => stmt(sql, x), run: async () => {
  const result = db.prepare(sql).run(...a);
  return { meta: { changes: result.changes } };
},
  first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }) });
const env = { DB: { prepare: stmt, batch: async (ops: any[]) => {
  db.exec('BEGIN'); try {
    const results = [];
    for (const o of ops) results.push(await o.run());
    db.exec('COMMIT');
    return results;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
} } };
db.exec(`INSERT INTO users (id,username,password_hash,role) VALUES ('u','root','x','super_admin');
  INSERT INTO prefects (id,full_name,grade) VALUES ('a','Amaya',12),('b','Bimali',11);
  INSERT INTO venues (id,name,min_prefects,max_prefects) VALUES ('v','Gate',1,1),('w','Hall',1,2);`);
const me = { id: 'u', role: 'duty_editor' };
const call = async (path: string, body: any = {}, method = 'POST', who = me) => {
  const r = await allocations(method, '/api/allocations' + path, body, who, env); return { status: r.status, ...(await r.json() as any) }; };

test('preview, apply, manual assign and confirm', async () => {
  const year = { academic_year: '2027', term: '1' };
  assert.equal((await call('', year, 'POST', { id: 'u', role: 'visitor' })).status, 403);
  const { id } = await call('', year);
  const p = await call(`/${id}/preview`, { mode: 'gaps' });
  assert.equal(p.proposed.length, 2);
  assert.equal((await call(`/${id}`, {}, 'GET')).assignments.length, 0);
  const apply = { mode: 'gaps', version: p.version, proposed: p.proposed };
  assert.equal((await call(`/${id}/apply`, apply)).status, 200);
  assert.equal((await call(`/${id}/apply`, apply)).status, 409); // stale
  const amayaAt = p.proposed.find((x: any) => x.prefectId === 'a').venueId;
  const other = amayaAt === 'v' ? 'w' : 'v';
  assert.equal((await call(`/${id}/assign`, { version: 2, venueId: other, add: ['a'] })).status, 409); // no silent move
  assert.equal((await call(`/${id}/assign`, { version: 2, venueId: amayaAt, remove: ['a'] })).status, 200);
  assert.equal((await call(`/${id}/assign`, { version: 3, venueId: amayaAt, add: ['a'] })).status, 200);
  assert.equal((await call(`/${id}/confirm`, { version: 4 })).status, 200);
  assert.equal((await call(`/${id}/assign`, { version: 5, venueId: amayaAt, remove: ['a'] })).status, 200);
  const allocation = db.prepare('SELECT status,version FROM allocations WHERE id=?').get(id) as any;
  assert.equal(allocation.status, 'confirmed');
  assert.equal(allocation.version, 6);
  assert.equal((await call(`/${id}/confirm`, { version: 6 })).status, 409);
  const snapshots = db.prepare('SELECT allocation_version,data_json FROM allocation_snapshots WHERE allocation_id=? ORDER BY allocation_version').all(id) as any[];
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots.map(snapshot => snapshot.allocation_version), [5, 6]);
  assert.match(snapshots[0].data_json, /Amaya/);
  assert.doesNotMatch(snapshots[0].data_json, /"class"|"section_id"/);
  assert.doesNotMatch(snapshots[1].data_json, /Amaya/);
});

test('confirms partial and empty drafts while recording venue vacancies', async () => {
  const { id } = await call('', { academic_year: '2027', term: '2' });
  const confirmed = await call(`/${id}/confirm`, { version: 1 });
  assert.equal(confirmed.status, 200);
  const saved = db.prepare('SELECT data_json FROM allocation_snapshots WHERE allocation_id=?').get(id) as any;
  const snapshot = JSON.parse(saved.data_json);
  assert.equal(snapshot.duties.length, 0);
  assert.deepEqual(snapshot.unfilled_venues.map((venue: any) => venue.venue), ['Gate', 'Hall']);
  assert.equal((await call(`/${id}/assign`, { version: 2, venueId: 'v', add: ['a'] })).status, 200);
  const current = db.prepare('SELECT status,version FROM allocations WHERE id=?').get(id) as any;
  assert.equal(current.status, 'confirmed');
  assert.equal(current.version, 3);
});

test('edits list details with optimistic versions and saves a new confirmed snapshot', async () => {
  const { id } = await call('', { name: 'District Meet', academic_year: '2028', term: '3' });
  assert.equal((await call(`/${id}`, { name: 'Sports Meet', academic_year: '2029', term: '1', version: 1 }, 'PATCH')).status, 200);
  assert.equal((await call(`/${id}`, { academic_year: '2030', term: '1', version: 1 }, 'PATCH')).status, 409);
  assert.equal((await call(`/${id}/confirm`, { version: 2 })).status, 200);
  const allocation = db.prepare('SELECT academic_year,term,version,status FROM allocations WHERE id=?').get(id) as any;
  assert.equal(allocation.academic_year, '2029');
  assert.equal(allocation.term, '1');
  assert.equal(allocation.version, 3);
  assert.equal(allocation.status, 'confirmed');
  assert.equal((await call(`/${id}`, {}, 'GET')).name, 'Sports Meet');
  assert.equal((await call(`/${id}`, { academic_year: '2029', term: '2', version: 3 }, 'PATCH')).status, 409);
  const snapshots = db.prepare('SELECT allocation_version,data_json FROM allocation_snapshots WHERE allocation_id=? ORDER BY allocation_version').all(id) as any[];
  assert.deepEqual(snapshots.map(snapshot => snapshot.allocation_version), [3]);
  assert.equal(JSON.parse(snapshots[0].data_json).academic_year, '2029');
  assert.equal(JSON.parse(snapshots[0].data_json).term, '1');
  assert.equal(JSON.parse(snapshots[0].data_json).name, 'Sports Meet');
});

test('archives a duty list without deleting assignments or saved snapshots', async () => {
  const { id } = await call('', { academic_year: '2029', term: '1' });
  assert.equal((await call(`/${id}/confirm`, { version: 1 })).status, 200);
  const assignment = db.prepare('SELECT id FROM prefects LIMIT 1').get() as any;
  db.prepare('INSERT INTO assignments VALUES (?,?,?,?)').run(id, 'v', assignment.id, 'manual');
  const snapshotBefore = db.prepare('SELECT COUNT(*) AS n FROM allocation_snapshots WHERE allocation_id=?').get(id) as any;
  assert.equal((await call(`/${id}`, { version: 2 }, 'DELETE')).status, 200);
  assert.equal((await call(`/${id}`, { version: 2 }, 'DELETE')).status, 409);
  const archived = db.prepare('SELECT status,version FROM allocations WHERE id=?').get(id) as any;
  const assignments = db.prepare('SELECT COUNT(*) AS n FROM assignments WHERE allocation_id=?').get(id) as any;
  const snapshotAfter = db.prepare('SELECT COUNT(*) AS n FROM allocation_snapshots WHERE allocation_id=?').get(id) as any;
  assert.equal(archived.status, 'archived');
  assert.equal(archived.version, 3);
  assert.equal(assignments.n, 1);
  assert.equal(snapshotAfter.n, snapshotBefore.n);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM change_events WHERE record_id=? AND after_json LIKE '%archived%'").get(id) as any).n, 1);
});

test('permanently deletes a list and snapshots while retaining its audit record', async () => {
  const { id } = await call('', { name: 'Delete Me', academic_year: '2030', term: '1' });
  assert.equal((await call(`/${id}/confirm`, { version: 1 })).status, 200);
  const prefect = db.prepare('SELECT id FROM prefects LIMIT 1').get() as any;
  db.prepare('INSERT INTO assignments VALUES (?,?,?,?)').run(id, 'v', prefect.id, 'manual');
  assert.throws(() => db.prepare('DELETE FROM allocation_snapshots WHERE allocation_id=?').run(id),
    /snapshots are permanent outside explicit list deletion/);
  assert.equal((await call(`/${id}/permanent-delete`, { version: 2 }, 'DELETE', { id: 'visitor', role: 'visitor' })).status, 403);
  assert.equal((await call(`/${id}/permanent-delete`, { version: 1 }, 'DELETE')).status, 409);
  assert.equal((await call(`/${id}/permanent-delete`, { version: 2 }, 'DELETE')).status, 200);
  assert.equal(db.prepare('SELECT 1 FROM allocations WHERE id=?').get(id), undefined);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM assignments WHERE allocation_id=?').get(id) as any).n, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM allocation_snapshots WHERE allocation_id=?').get(id) as any).n, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM allocation_purge_guard WHERE allocation_id=?').get(id) as any).n, 0);
  const audit = db.prepare("SELECT action,result FROM audit_logs WHERE entity=?").get(id) as any;
  assert.equal(audit.action, 'allocation.permanent_delete');
  assert.equal(JSON.parse(audit.result).name, 'Delete Me');
});

test('manual assignments can explicitly override a seniority warning', async () => {
  db.exec(`INSERT INTO prefects (id,full_name,grade,active) VALUES ('junior','Junior Prefect',9,1);
    INSERT INTO venues (id,name,grade,min_prefects,max_prefects) VALUES ('upper','Upper Hall',12,1,1);`);
  const { id } = await call('', { academic_year: '2027', term: '3' });
  const request = { version: 1, venueId: 'upper', add: ['junior'] };
  const denied = await call(`/${id}/assign`, request);
  assert.equal(denied.status, 409);
  assert.equal(denied.needsOverride, true);
  assert.equal((await call(`/${id}/assign`, { ...request, override: true })).status, 200);
  assert.ok((await call(`/${id}`, {}, 'GET')).issues.some((issue: any) => issue.code === 'seniority'));
});

test('auto preview reserves linked section leaders and snapshots them separately', async () => {
  db.exec(`INSERT INTO sections (id,name) VALUES ('leader-section','Leader section');
    INSERT INTO prefects (id,full_name,grade) VALUES
      ('section-member','Senior member',13),
      ('section-lead','Section head',7),
      ('section-co-lead','Section co-head',7);
    UPDATE sections SET head_prefect_id='section-lead',co_head_prefect_id='section-co-lead' WHERE id='leader-section';
    INSERT INTO venues (id,name,section_id,grade,min_prefects,max_prefects)
      VALUES ('leader-venue','Leader venue','leader-section',7,1,2);`);
  const { id } = await call('', { academic_year: '2028', term: '2' });
  const preview = await call(`/${id}/preview`, { mode: 'gaps' });
  assert.ok(!preview.proposed.some((assignment: any) => ['section-lead', 'section-co-lead'].includes(assignment.prefectId)));
  assert.equal((await call(`/${id}/assign`, {
    version: preview.version, venueId: 'leader-venue', add: ['section-lead']
  })).status, 400);
  assert.equal((await call(`/${id}/apply`, {
    version: preview.version, mode: 'gaps', proposed: preview.proposed
  })).status, 200);
  assert.equal((await call(`/${id}/confirm`, { version: preview.version + 1 })).status, 200);
  const saved = db.prepare('SELECT data_json FROM allocation_snapshots WHERE allocation_id=?').get(id) as any;
  const sectionLeaders = JSON.parse(saved.data_json).section_leaders;
  assert.deepEqual(sectionLeaders.map((leader: any) => leader.role).sort(), ['Section Co-head', 'Section Head']);
  assert.ok(sectionLeaders.every((leader: any) => leader.section === 'Leader section'));
});

test('rejects existing venue assignments for section leaders until they are removed', async () => {
  db.exec(`INSERT INTO sections (id,name) VALUES ('reserved-section','Reserved section');
    INSERT INTO prefects (id,full_name,grade) VALUES ('reserved-head','Reserved head',12);
    UPDATE sections SET head_prefect_id='reserved-head' WHERE id='reserved-section';`);
  const { id } = await call('', { academic_year: '2028', term: '3' });
  db.prepare('INSERT INTO assignments VALUES (?,?,?,?)').run(id, 'v', 'reserved-head', 'manual');
  const detail = await call(`/${id}`, {}, 'GET');
  assert.ok(detail.issues.some((issue: any) => issue.code === 'section_leader'));
  const blocked = await call(`/${id}/confirm`, { version: 1 });
  assert.equal(blocked.status, 409);
  assert.ok(blocked.issues.some((issue: any) => issue.code === 'section_leader'));
  assert.equal((await call(`/${id}/assign`, {
    version: 1, venueId: 'v', remove: ['reserved-head']
  })).status, 200);
});

test('still blocks confirming unsafe assignments despite allowing vacancies', async () => {
  db.exec(`INSERT INTO prefects (id,full_name,grade,active) VALUES ('inactive','Inactive Prefect',12,0);`);
  const { id } = await call('', { academic_year: '2028', term: '1' });
  db.prepare('INSERT INTO assignments VALUES (?,?,?,?)').run(id, 'v', 'inactive', 'manual');
  const result = await call(`/${id}/confirm`, { version: 1 });
  assert.equal(result.status, 409);
  assert.ok(result.issues.some((issue: any) => issue.code === 'inactive_prefect'));
});

test('PostgreSQL assignment aliases preserve their camel-case names during validation', async () => {
  const postgresEnv = { DB: {
    dialect: 'postgres',
    prepare(sql: string) {
      return { bind() {
        return {
          first: async () => ({ id: 'allocation', status: 'draft', version: 1 }),
          all: async () => {
            if (sql === 'SELECT * FROM prefects')
              return { results: [{ id: 'prefect', full_name: 'Amaya', grade: 12, active: 1 }] };
            if (sql.startsWith('SELECT v.*'))
              return { results: [{ id: 'venue', name: 'Gate', active: 1, min_prefects: 1, max_prefects: 1 }] };
            if (sql.includes('FROM assignments')) {
              const keys = sql.includes('AS "venueId"')
                ? { venueId: 'venue', prefectId: 'prefect', source: 'auto' }
                : { venueid: 'venue', prefectid: 'prefect', source: 'auto' };
              return { results: [keys] };
            }
            return { results: [] };
          }
        };
      } };
    }
  } };

  const response = await allocations('GET', '/api/allocations/allocation', {}, me, postgresEnv);
  const detail: any = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(detail.assignments, [{ venueId: 'venue', prefectId: 'prefect', source: 'auto' }]);
  assert.ok(!detail.issues.some((issue: any) => issue.code === 'missing_record'));
});
