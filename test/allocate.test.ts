import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate, validate, eligible, type Prefect, type Venue } from '../src/engine/allocate.ts';
const p = (id: string, grade: number, x: Partial<Prefect> = {}): Prefect => ({ id, name: id, grade, active: true, ...x });
const v = (id: string, grade: number | null, min = 1, max = min): Venue => ({ id, name: id, grade, min, max, active: true });
const pairs = (r: ReturnType<typeof allocate>) => r.proposed.map(a => `${a.venueId}:${a.prefectId}`).sort();

test('senior prefect gets senior class', () =>
  assert.deepEqual(pairs(allocate([p('g10', 10), p('g11', 11)], [v('6C', 6), v('9C', 9)], [], 'full')), ['6C:g10', '9C:g11']));
test('grade rules and configurable top grade', () => {
  assert.equal(eligible(p('a', 10), v('x', 10), 11), false);
  assert.equal(eligible(p('a', 11), v('x', 11), 11), true);
  assert.equal(eligible(p('a', 11), v('x', 11), 13), false);
});
test('excludes leaders and inactive, reports vacancies', () => {
  const r = allocate([p('h', 11, { position: 'head' }), p('i', 11, { active: false }), p('a', 10)], [v('6C', 6, 3)], [], 'full');
  assert.deepEqual(pairs(r), ['6C:a']);
  assert.equal(r.vacancies[0].missing, 2);
});
test('gaps mode keeps manual work and stops at minimum', () => {
  const r = allocate([p('a', 11), p('b', 10), p('c', 10)], [v('6C', 6, 2, 3)], [{ venueId: '6C', prefectId: 'a', source: 'manual' }], 'gaps');
  assert.equal(r.proposed.length, 1);
  assert.equal(r.unassigned.length, 1);
});
test('full mode never exceeds maximum', () =>
  assert.equal(allocate([p('a', 11), p('b', 11), p('c', 11)], [v('6C', 6, 1, 2)], [], 'full').proposed.length, 2));
test('prefers prefects from the venue section, then seniority and male gender', () => {
  const venue = { ...v('science-hall', null), sectionId: 'science' };
  const result = allocate([
    p('arts-senior', 13, { sectionId: 'arts', gender: 'M' }),
    p('science-junior', 11, { sectionId: 'science', gender: 'M' }),
    p('science-senior-female', 12, { sectionId: 'science', gender: 'F' }),
    p('science-senior-male', 12, { sectionId: 'science', gender: 'M' })
  ], [venue], [], 'gaps');
  assert.deepEqual(pairs(result), ['science-hall:science-senior-male']);
});
test('prioritizes an eligible section head for a venue in their section', () => {
  const venue = { ...v('science-hall', 6), sectionId: 'science' };
  const result = allocate([
    p('senior-member', 13, { sectionId: 'science' }),
    p('section-head', 11, { sectionId: 'science', sectionHead: true })
  ], [venue], [], 'gaps');
  assert.deepEqual(pairs(result), ['science-hall:section-head']);
});
test('auto-assigns a linked section head in their section when normal grade eligibility would exclude them', () => {
  const venue = { ...v('science-hall', 7), sectionId: 'science' };
  const result = allocate([
    p('section-head', 7, { sectionId: 'science', sectionHead: true }),
    p('other-prefect', 8, { sectionId: 'science' })
  ], [venue], [], 'gaps');
  assert.deepEqual(pairs(result), ['science-hall:section-head']);
  assert.deepEqual(result.unassignedSectionHeads, []);
});
test('gaps assigns both section leaders beyond a met minimum without displacing anyone', () => {
  const venue = { ...v('science-hall', 6, 1, 3), sectionId: 'science' };
  const existing = [{ venueId: venue.id, prefectId: 'member', source: 'manual' as const }];
  const result = allocate([
    p('member', 13, { sectionId: 'science' }),
    p('head', 12, { sectionId: 'science', sectionHead: true }),
    p('co-head', 11, { sectionId: 'science', sectionHead: true })
  ], [venue], existing, 'gaps');
  assert.deepEqual(pairs(result), ['science-hall:co-head', 'science-hall:head']);
  assert.deepEqual(result.unassignedSectionHeads, []);
});
test('gaps does not displace assignments when leaders have no remaining section capacity', () => {
  const venue = { ...v('science-hall', 6, 1, 1), sectionId: 'science' };
  const existing = [{ venueId: venue.id, prefectId: 'member', source: 'manual' as const }];
  const result = allocate([
    p('member', 13, { sectionId: 'science' }),
    p('head', 12, { sectionId: 'science', sectionHead: true })
  ], [venue], existing, 'gaps');
  assert.deepEqual(result.proposed, []);
  assert.deepEqual(result.unassignedSectionHeads, ['head']);
});
test('manual violations are reported', () => {
  const codes = validate([p('a', 8), p('b', 11)], [v('9C', 9, 1, 1)],
    [{ venueId: '9C', prefectId: 'a', source: 'manual' }, { venueId: '9C', prefectId: 'b', source: 'manual' }]).map(i => i.code);
  assert.ok(codes.includes('seniority') && codes.includes('overstaffed'));
});
