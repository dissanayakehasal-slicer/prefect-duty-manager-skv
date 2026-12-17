const editableFields: Record<string, string[]> = {
  prefects: ['full_name', 'grade', 'gender', 'position', 'active'],
  venues: ['name', 'section_id', 'grade', 'min_prefects', 'max_prefects', 'active'],
  sections: ['name', 'head', 'co_head']
};

export function recordPayload(table: string, values: Record<string, any>) {
  const fields = editableFields[table];
  if (!fields) throw new Error(`Unsupported record type: ${table}`);
  const body = Object.fromEntries(fields.map(field => [field, values[field]]).filter(([, value]) => value !== undefined));
  for (const key of ['section_id', 'gender', 'position', 'head', 'co_head'])
    if (body[key] === '') body[key] = null;
  if (table === 'venues' && body.grade === '') body.grade = null;
  return body;
}
