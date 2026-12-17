export type Prefect = { id: string; name: string; grade: number; active: boolean; position?: string | null; gender?: 'M' | 'F' | null; class?: string | null; sectionHead?: boolean };
export type Venue = { id: string; name: string; grade: number | null; min: number; max: number; active: boolean; section?: string | null };
export type Assignment = { venueId: string; prefectId: string; source: 'manual' | 'auto' };
export type Issue = { severity: 'critical' | 'warning' | 'info'; code: string; message: string; fix: string; venueId?: string; prefectId?: string };

export const highestGrade = (ps: Prefect[]) => Math.max(0, ...ps.filter(p => p.active).map(p => p.grade));

/** Juniors only, except the highest active prefect grade may cover its own grade. */
export const eligible = (p: Prefect, v: Venue, top: number) =>
  v.grade === null || p.grade > v.grade || (p.grade === top && v.grade === top);

const sameClass = (prefect: Prefect, venue: Venue) =>
  Boolean(prefect.class?.trim() && venue.section?.trim()
    && prefect.class.trim().toLowerCase() === venue.section.trim().toLowerCase());

/** Returns ONLY proposed additions; existing assignments are never changed.
 *  Section heads/co-heads are reserved for leadership and are never assigned to venues.
 *  'gaps' fills each minimum. 'full' also spreads spare prefects up to each maximum. */
export function allocate(prefects: Prefect[], venues: Venue[], existing: Assignment[], mode: 'full' | 'gaps') {
  const top = highestGrade(prefects);
  const used = new Set(existing.map(a => a.prefectId));
  const pool = prefects.filter(p => p.active && !p.position && !p.sectionHead && !used.has(p.id));
  const open = venues.filter(v => v.active)
    .sort((a, b) => (b.grade ?? 0) - (a.grade ?? 0) || a.name.localeCompare(b.name));
  const count = new Map(open.map(v => [v.id, existing.filter(a => a.venueId === v.id).length]));
  const proposed: Assignment[] = [];
  const priority = (a: Prefect, b: Prefect, venue: Venue) =>
    Number(sameClass(b, venue)) - Number(sameClass(a, venue))
    || b.grade - a.grade
    || Number(b.gender === 'M') - Number(a.gender === 'M')
    || a.name.localeCompare(b.name)
    || a.id.localeCompare(b.id);
  const bestIndex = (venue: Venue) => pool
    .map((prefect, index) => ({ prefect, index }))
    .filter(({ prefect }) => eligible(prefect, venue, top))
    .sort((a, b) => priority(a.prefect, b.prefect, venue))[0]?.index;
  const place = (i: number, v: Venue) => {
    const [p] = pool.splice(i, 1);
    proposed.push({ venueId: v.id, prefectId: p.id, source: 'auto' });
    count.set(v.id, count.get(v.id)! + 1);
  };

  // Most restrictive venue first: fills the largest possible number of minimum places.
  for (const v of open) {
    while (count.get(v.id)! < Math.min(v.min, v.max)) {
      const i = bestIndex(v);
      if (i === undefined) break;
      place(i, v);
    }
  }
  if (mode === 'full') {
    while (pool.length) {
      const choices = open.filter(v => count.get(v.id)! < v.max)
        .map(v => ({ venue: v, prefectIndex: bestIndex(v) }))
        .filter(choice => choice.prefectIndex !== undefined)
        .sort((a, b) => {
          const aPrefect = pool[a.prefectIndex!], bPrefect = pool[b.prefectIndex!];
          return Number(sameClass(bPrefect, b.venue)) - Number(sameClass(aPrefect, a.venue))
            || bPrefect.grade - aPrefect.grade
            || Number(bPrefect.gender === 'M') - Number(aPrefect.gender === 'M')
            || count.get(a.venue.id)! / a.venue.max - count.get(b.venue.id)! / b.venue.max
            || a.venue.name.localeCompare(b.venue.name);
        });
      if (!choices.length) break;
      const { venue, prefectIndex } = choices[0];
      place(prefectIndex!, venue);
    }
  }
  const vacancies = open.map(v => ({ venueId: v.id, missing: Math.max(0, v.min - count.get(v.id)!) })).filter(x => x.missing);
  return { proposed, vacancies, unassigned: pool.map(p => p.id) };
}

export function validate(prefects: Prefect[], venues: Venue[], assignments: Assignment[]): Issue[] {
  const out: Issue[] = [];
  const add = (severity: Issue['severity'], code: string, message: string, fix: string, ref: Partial<Issue> = {}) =>
    out.push({ severity, code, message, fix, ...ref });
  const top = highestGrade(prefects);
  const seen = new Set<string>();
  for (const a of assignments) {
    const p = prefects.find(x => x.id === a.prefectId), v = venues.find(x => x.id === a.venueId);
    const ref = { prefectId: a.prefectId, venueId: a.venueId };
    if (!p || !v) { add('critical', 'missing_record', 'Assignment points to a missing record', 'Remove the assignment', ref); continue; }
    if (seen.has(p.id)) add('warning', 'duplicate', `${p.name} has more than one duty`, 'Keep one assignment', ref);
    seen.add(p.id);
    if (!p.active) add('critical', 'inactive_prefect', `${p.name} is inactive`, 'Replace this prefect', ref);
    if (p.position) add('critical', 'leadership', `${p.name} is a Head Board member`, 'Remove from ordinary duty', ref);
    if (p.sectionHead) add('critical', 'section_leader', `${p.name} is a Section Head or Co-head and cannot be assigned to a duty venue`, 'Remove this venue assignment; section leadership is recorded separately', ref);
    if (!v.active) add('warning', 'inactive_venue', `${v.name} is inactive`, 'Remove the assignment', ref);
    if (!eligible(p, v, top)) add('warning', 'seniority', `${p.name} (Grade ${p.grade}) is on ${v.name}`, 'Assign a more senior prefect', ref);
  }
  for (const v of venues.filter(v => v.active)) {
    const n = assignments.filter(a => a.venueId === v.id).length, ref = { venueId: v.id };
    if (n === 0 && v.min > 0) add('critical', 'empty', `${v.name} has no prefects`, `Assign ${v.min}`, ref);
    else if (n < v.min) add('warning', 'understaffed', `${v.name} is ${v.min - n} short`, 'Run Auto Fill Gaps', ref);
    if (n > v.max) add('critical', 'overstaffed', `${v.name} is ${n - v.max} over capacity`, 'Remove prefects', ref);
  }
  for (const p of prefects.filter(p => p.active && !p.position && !p.sectionHead && !seen.has(p.id)))
    add('info', 'unassigned', `${p.name} has no duty`, 'Assign to a venue', { prefectId: p.id });
  return out;
}
