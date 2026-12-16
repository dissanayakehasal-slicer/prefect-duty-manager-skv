import { Pool } from '@neondatabase/serverless';
import { del, get, put } from '@vercel/blob';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import worker from '../src/worker/index.ts';
import { createPostgresDatabase } from '../src/worker/postgres.ts';

let pool: Pool | undefined;
let logoFile: Promise<Buffer> | undefined;

function databasePool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not configured');
  pool ??= new Pool({ connectionString, max: 5 });
  return pool;
}

const blobStore = {
  put: async (pathname: string, value: Uint8Array, options: { httpMetadata?: { contentType?: string } }) =>
    put(pathname, Buffer.from(value), {
      access: 'public',
      addRandomSuffix: false,
      contentType: options.httpMetadata?.contentType
    }),
  get: async (url: string) => {
    const blob = await get(url, { access: 'public', useCache: false });
    if (!blob || blob.statusCode === 304) return null;
    const bytes = await new Response(blob.stream).arrayBuffer();
    return { arrayBuffer: async () => bytes };
  },
  delete: (url: string) => del(url)
};

const assets = {
  fetch: async (request: Request) => {
    if (new URL(request.url).pathname !== '/logo.png') return new Response('Not found', { status: 404 });
    logoFile ??= readFile(join(process.cwd(), 'assets', 'logo.png'));
    return new Response(new Uint8Array(await logoFile), { headers: { 'content-type': 'image/png' } });
  }
};

export default {
  async fetch(request: Request) {
    if (!process.env.DATABASE_URL)
      return Response.json({ error: 'Database is not configured for this deployment' }, { status: 503 });
    const blobConfigured = Boolean(process.env.BLOB_READ_WRITE_TOKEN
      || (process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN));
    return worker.fetch(request, {
      DB: createPostgresDatabase(databasePool()),
      R2: blobConfigured ? blobStore : undefined,
      ASSETS: assets,
      SETUP_TOKEN: process.env.SETUP_TOKEN
    });
  }
};
