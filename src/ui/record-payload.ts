const editableFields: Record<string, string[]> = {
  prefects: ['full_name', 'grade', 'gender', 'class', 'position', 'active'],
  venues: ['name', 'section_id', 'grade', 'min_prefects', 'max_prefects', 'active'],
  sections: ['name', 'head_prefect_id', 'co_head_prefect_id']
};

export function recordPayload(table: string, values: Record<string, any>) {
  const fields = editableFields[table];
  if (!fields) throw new Error(`Unsupported record type: ${table}`);
  const body = Object.fromEntries(fields.map(field => [field, values[field]]).filter(([, value]) => value !== undefined));
  for (const key of ['section_id', 'gender', 'class', 'position', 'head_prefect_id', 'co_head_prefect_id'])
    if (body[key] === '') body[key] = null;
  if (table === 'venues' && body.grade === '') body.grade = null;
  return body;
}
