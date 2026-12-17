import api from './[...path].ts';

export async function forwardApiRequest(request: Request): Promise<Request | null> {
  const url = new URL(request.url);
  const routes = url.searchParams.getAll('__svpdms_route');
  const route = routes[routes.length - 1]?.replace(/\/+$/, '');
  const segments = route?.split('/');
  if (!segments?.length || segments.some(segment => !/^[\w.-]+$/.test(segment) || segment === '.' || segment === '..'))
    return null;

  url.pathname = `/api/${segments.map(encodeURIComponent).join('/')}`;
  url.searchParams.delete('__svpdms_route');
  const init: RequestInit = {
    method: request.method,
    headers: request.headers,
    redirect: request.redirect
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') init.body = await request.arrayBuffer();
  return new Request(url, init);
}

export default {
  async fetch(request: Request) {
    const forwarded = await forwardApiRequest(request);
    if (!forwarded) return Response.json({ error: 'Invalid API route' }, { status: 400 });
    return api.fetch(forwarded);
  }
};
