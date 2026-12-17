export type Prefect = { id: string; name: string; grade: number; active: boolean; position?: string | null; gender?: 'M' | 'F' | null; sectionId?: string | null; sectionHead?: boolean };
export type Venue = { id: string; name: string; grade: number | null; min: number; max: number; active: boolean; sectionId?: string | null };
export type Assignment = { venueId: string; prefectId: string; source: 'manual' | 'auto' };
export type Issue = { severity: 'critical' | 'warning' | 'info'; code: string; message: string; fix: string; venueId?: string; prefectId?: string };

export const highestGrade = (ps: Prefect[]) => Math.max(0, ...ps.filter(p => p.active).map(p => p.grade));

/** Juniors only, except the highest active prefect grade may cover its own grade. */
export const eligible = (p: Prefect, v: Venue, top: number) =>
  v.grade === null || p.grade > v.grade || (p.grade === top && v.grade === top);

/** Returns ONLY proposed additions; existing assignments are never changed.
 *  Both modes first place eligible section heads/co-heads in their own section when capacity allows.
 *  'gaps' then fills each minimum. 'full' also spreads spare prefects up to each maximum. */
export function allocate(prefects: Prefect[], venues: Venue[], existing: Assignment[], mode: 'full' | 'gaps') {
  const top = highestGrade(prefects);
  const used = new Set(existing.map(a => a.prefectId));
  const pool = prefects.filter(p => p.active && !p.position && !used.has(p.id));
  const open = venues.filter(v => v.active)
    .sort((a, b) => (b.grade ?? 0) - (a.grade ?? 0) || a.name.localeCompare(b.name));
  const count = new Map(open.map(v => [v.id, existing.filter(a => a.venueId === v.id).length]));
  const proposed: Assignment[] = [];
  const isSectionHeadFor = (p: Prefect, venue: Venue) =>
    p.sectionHead === true && p.sectionId != null && p.sectionId === venue.sectionId;
  const priority = (a: Prefect, b: Prefect, venue: Venue) =>
    Number(isSectionHeadFor(b, venue)) - Number(isSectionHeadFor(a, venue))
    || Number(b.sectionId === venue.sectionId && venue.sectionId != null) -
      Number(a.sectionId === venue.sectionId && venue.sectionId != null)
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

  const leaders = pool.filter(p => p.sectionHead === true && p.sectionId != null)
    .sort((a, b) => b.grade - a.grade || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  for (const leader of leaders) {
    const prefectIndex = pool.findIndex(p => p.id === leader.id);
    const venue = open.filter(v => v.sectionId === leader.sectionId
      && count.get(v.id)! < v.max && eligible(leader, v, top))
      .sort((a, b) =>
        Number(count.get(a.id)! >= a.min) - Number(count.get(b.id)! >= b.min)
        || count.get(a.id)! / a.max - count.get(b.id)! / b.max
        || a.name.localeCompare(b.name)
        || a.id.localeCompare(b.id))[0];
    if (prefectIndex >= 0 && venue) place(prefectIndex, venue);
  }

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
          return Number(isSectionHeadFor(bPrefect, b.venue)) - Number(isSectionHeadFor(aPrefect, a.venue))
            || Number(bPrefect.sectionId === b.venue.sectionId && b.venue.sectionId != null)
            - Number(aPrefect.sectionId === a.venue.sectionId && a.venue.sectionId != null)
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
  const assigned = new Map([...existing, ...proposed].map(a => [a.prefectId, a.venueId]));
  const unassignedSectionHeads = prefects.filter(p => p.active && !p.position && p.sectionHead === true
    && p.sectionId != null
    && !open.some(v => v.sectionId === p.sectionId && assigned.get(p.id) === v.id))
    .map(p => p.id);
  return { proposed, vacancies, unassigned: pool.map(p => p.id), unassignedSectionHeads };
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
    if (!v.active) add('warning', 'inactive_venue', `${v.name} is inactive`, 'Remove the assignment', ref);
    if (!eligible(p, v, top)) add('warning', 'seniority', `${p.name} (Grade ${p.grade}) is on ${v.name}`, 'Assign a more senior prefect', ref);
    if (p.sectionHead && p.sectionId && p.sectionId !== v.sectionId)
      add('warning', 'section_leader', `${p.name} is assigned outside their section`, 'Reassign to a venue in their section', ref);
  }
  for (const v of venues.filter(v => v.active)) {
    const n = assignments.filter(a => a.venueId === v.id).length, ref = { venueId: v.id };
    if (n === 0 && v.min > 0) add('critical', 'empty', `${v.name} has no prefects`, `Assign ${v.min}`, ref);
    else if (n < v.min) add('warning', 'understaffed', `${v.name} is ${v.min - n} short`, 'Run Auto Fill Gaps', ref);
    if (n > v.max) add('critical', 'overstaffed', `${v.name} is ${n - v.max} over capacity`, 'Remove prefects', ref);
  }
  for (const p of prefects.filter(p => p.active && !p.position && !seen.has(p.id)))
    add('info', 'unassigned', `${p.name} has no duty`, 'Assign to a venue', { prefectId: p.id });
  return out;
}
