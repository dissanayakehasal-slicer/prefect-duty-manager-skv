import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forwardApiRequest } from '../api/router.ts';

test('forwards nested Vercel API routes while preserving query, headers and body', async () => {
  const body = JSON.stringify({ csv: 'full_name,grade\nA Prefect,12' });
  const request = new Request(
    'https://sv-pdms.vercel.app/api/router?__svpdms_route=import%2Fprefects&source=excel',
    { method: 'POST', headers: { origin: 'https://sv-pdms.vercel.app', 'content-type': 'application/json' }, body }
  );
  const forwarded = await forwardApiRequest(request);
  assert.ok(forwarded);
  const url = new URL(forwarded.url);
  assert.equal(url.pathname, '/api/import/prefects');
  assert.equal(url.searchParams.get('source'), 'excel');
  assert.equal(url.searchParams.has('__svpdms_route'), false);
  assert.equal(forwarded.headers.get('origin'), 'https://sv-pdms.vercel.app');
  assert.equal(await forwarded.text(), body);
});

test('normalizes trailing slashes from optional rewrite splats for allocation routes', async () => {
  for (const [route, expectedPath] of [
    ['allocations/draft-id/', '/api/allocations/draft-id'],
    ['allocations/draft-id/preview/', '/api/allocations/draft-id/preview']
  ]) {
    const request = new Request(`https://sv-pdms.vercel.app/api/router?__svpdms_route=${encodeURIComponent(route)}`);
    const forwarded = await forwardApiRequest(request);
    assert.ok(forwarded);
    assert.equal(new URL(forwarded.url).pathname, expectedPath);
  }
});

test('rejects invalid rewritten API paths', async () => {
  const request = new Request('https://sv-pdms.vercel.app/api/router?__svpdms_route=..%2Fusers');
  assert.equal(await forwardApiRequest(request), null);
});
