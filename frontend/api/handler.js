export const config = { api: { bodyParser: false, responseLimit: '30mb' } };
export const maxDuration = 60;

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const PROXY_TIMEOUT_MS = 50000;

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function resolvePathAndQuery(req) {
  const incoming = new URL(String(req.url || '/api/handler'), 'https://' + String(req.headers?.host || 'mih-ams-attendance.vercel.app'));
  const captured = req.query?.path;
  let suffix = Array.isArray(captured) ? captured.join('/') : String(captured || '');
  if (!suffix) {
    const parts = incoming.pathname.split('/').filter(Boolean);
    suffix = parts[0] === 'api' ? parts.slice(1).filter((x) => x !== 'handler').join('/') : '';
  }
  suffix = suffix.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!suffix || suffix.split('/').some((part) => part === '.' || part === '..')) {
    throw new Error('Invalid API path.');
  }
  incoming.searchParams.delete('path');
  return { suffix, search: incoming.search };
}

function getUpstreamUrl(req) {
  const configured = String(process.env.AMS_API_URL || '').trim();
  if (!configured) throw new Error('AMS_API_URL is not configured.');
  let base;
  try { base = new URL(configured); } catch { throw new Error('AMS_API_URL is not a valid HTTPS URL.'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('AMS_API_URL must be an HTTPS function URL without credentials, query, or fragment.');
  }
  const { suffix, search } = resolvePathAndQuery(req);
  const target = new URL(base.origin);
  target.pathname = base.pathname.replace(/\/+$/, '') + '/api/' + suffix;
  target.search = search;
  return target;
}

function createUpstreamHeaders(req) {
  const headers = new Headers();
  const source = req.headers || {};
  for (const name of ['accept', 'authorization', 'content-type', 'cookie', 'origin', 'user-agent', 'x-request-id']) {
    if (typeof source[name] === 'string' && source[name]) headers.set(name, source[name]);
  }
  const publishableKey = String(process.env.AMS_SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (!publishableKey) throw new Error('AMS_SUPABASE_PUBLISHABLE_KEY is not configured.');
  headers.set('apikey', publishableKey);
  if (typeof source.host === 'string') headers.set('x-forwarded-host', source.host);
  headers.set('x-forwarded-proto', 'https');
  headers.set('x-ams-upstream-proxy', 'vercel');
  return headers;
}

export default async function handler(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Allow', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    return res.end();
  }
  if (!ALLOWED_METHODS.has(method)) {
    res.setHeader('Allow', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    return sendJson(res, 405, { ok: false, code: 'AMS_METHOD_NOT_ALLOWED', error: 'HTTP method is not supported.' });
  }

  let targetUrl;
  let headers;
  try {
    targetUrl = getUpstreamUrl(req);
    headers = createUpstreamHeaders(req);
  } catch (error) {
    console.error('[AMS Supabase API proxy] Configuration error:', error.message);
    return sendJson(res, 503, {
      ok: false,
      code: 'AMS_API_MISCONFIGURED',
      error: 'The attendance API is not configured correctly for this deployment.',
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
  timeout.unref?.();

  try {
    const init = { method, headers, redirect: 'manual', signal: controller.signal };
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = req;
      init.duplex = 'half';
    }
    const upstream = await fetch(targetUrl, init);
    res.statusCode = upstream.status;
    for (const name of ['content-type', 'content-disposition', 'cache-control', 'etag', 'last-modified', 'retry-after', 'vary']) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    const cookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
    if (cookies.length) res.setHeader('Set-Cookie', cookies);
    const body = method === 'HEAD' || upstream.status === 204 || upstream.status === 304
      ? Buffer.alloc(0)
      : Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(body.length));
    return res.end(body);
  } catch (error) {
    const timedOut = error?.name === 'AbortError';
    console.error('[AMS Supabase API proxy] Upstream request failed:', timedOut ? 'timeout' : error?.message || 'network error');
    if (!res.writableEnded && !res.destroyed) {
      return sendJson(res, timedOut ? 504 : 503, {
        ok: false,
        code: timedOut ? 'AMS_API_TIMEOUT' : 'AMS_API_UNREACHABLE',
        error: timedOut ? 'The attendance API did not respond in time.' : 'The attendance API could not be reached. Please retry.',
      });
    }
  } finally {
    clearTimeout(timeout);
  }
}
