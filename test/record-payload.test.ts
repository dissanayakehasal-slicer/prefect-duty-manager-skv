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
    section_id: 'science'
  }), {
    full_name: 'Sample Prefect',
    grade: 12,
    gender: null,
    section_id: 'science',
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

test('section payloads use linked prefect identities, not legacy free-text names', () => {
  assert.deepEqual(recordPayload('sections', {
    id: 'section-id',
    name: 'Science',
    head: 'Legacy free-text',
    co_head: 'Legacy free-text',
    head_prefect_id: 'prefect-1',
    co_head_prefect_id: ''
  }), {
    name: 'Science',
    head_prefect_id: 'prefect-1',
    co_head_prefect_id: null
  });
});
