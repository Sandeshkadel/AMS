const PROXY_TIMEOUT_MS = 110000;
const SAFE_METHODS = new Set(['GET', 'HEAD']);

function json(status, code, error, hint) {
  return new Response(JSON.stringify({
    ok: false,
    code,
    error,
    ...(hint ? { hint } : {}),
  }), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

function backendOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('AMS_BACKEND_URL must be a valid HTTPS origin.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
      (parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash) {
    throw new Error('AMS_BACKEND_URL must be an HTTPS origin without a path, credentials, query, or fragment.');
  }
  return parsed.origin;
}

function upstreamUrl(requestUrl, origin) {
  const incoming = new URL(requestUrl);
  let pathname = incoming.pathname;
  // Socket.IO is intentionally configured for HTTP long-polling. Keep it
  // same-origin in the browser, then map it to Express' /socket.io endpoint.
  if (pathname === '/api/socket.io' || pathname.startsWith('/api/socket.io/')) {
    pathname = pathname.slice(4);
  }
  const target = new URL(origin);
  target.pathname = pathname;
  target.search = incoming.search;
  return target.toString();
}

export async function onRequest(context) {
  const { request, env } = context;
  const method = String(request.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      },
    });
  }

  let origin;
  try {
    origin = backendOrigin(env.AMS_BACKEND_URL);
  } catch (error) {
    return json(503, 'AMS_BACKEND_MISCONFIGURED',
      'The office attendance server URL is invalid. Check the AMS_BACKEND_URL Pages setting.');
  }

  if (!origin) {
    return json(503, 'AMS_BACKEND_NOT_CONFIGURED',
      'The office attendance server has not been connected yet.',
      'Start the office AMS launcher and set AMS_BACKEND_URL in Cloudflare Pages to its HTTPS tunnel origin.');
  }

  let target;
  try {
    target = upstreamUrl(request.url, origin);
  } catch {
    return json(400, 'AMS_INVALID_API_PATH', 'Invalid attendance API request path.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);

  try {
    // Clone the incoming request with its path moved to the office API. This
    // preserves JSON, multipart, export and cookie payloads without buffering.
    const proxyRequest = new Request(target, request);
    proxyRequest.headers.set('x-forwarded-host', new URL(request.url).host);
    proxyRequest.headers.set('x-forwarded-proto', 'https');
    proxyRequest.headers.set('x-ams-upstream-proxy', 'cloudflare-pages');
    const clientIp = request.headers.get('cf-connecting-ip');
    if (clientIp) proxyRequest.headers.set('x-forwarded-for', clientIp);

    const upstream = await fetch(proxyRequest, { signal: controller.signal });
    const headers = new Headers(upstream.headers);
    headers.set('Cache-Control', 'no-store');

    // No compression/content-length headers are rewritten: Workers forwards
    // the response stream and the upstream body as-is.
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  } catch (error) {
    const timedOut = error?.name === 'AbortError';
    return json(
      timedOut ? 504 : 503,
      timedOut ? 'AMS_BACKEND_TIMEOUT' : 'AMS_BACKEND_OFFLINE',
      timedOut
        ? 'The office attendance server did not respond in time.'
        : 'The office attendance server is not reachable. Check that the office PC and Cloudflare Tunnel are online.',
    );
  } finally {
    clearTimeout(timeout);
  }
}
