import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordPayload } from '../src/ui/record-payload.ts';

test('prefect edit payload only contains supported editable fields', () => {
  assert.deepEqual(recordPayload('prefects', {
    id: 'prefect-id',
    created_at: '2026-12-17',
    full_name: 'Sample Prefect',
    grade: 12,
    gender: '',
    position: '',
    active: 1,
    class: 'Legacy Class',
    section_id: 'Legacy Section'
  }), {
    full_name: 'Sample Prefect',
    grade: 12,
    gender: null,
    position: null,
    active: 1
  });
});

test('optional venue fields are normalized for the API', () => {
  assert.deepEqual(recordPayload('venues', {
    id: 'venue-id',
    name: 'Main Gate',
    section_id: '',
    grade: '',
    min_prefects: 0,
    max_prefects: 1,
    active: 1
  }), {
    name: 'Main Gate',
    section_id: null,
    grade: null,
    min_prefects: 0,
    max_prefects: 1,
    active: 1
  });
});
