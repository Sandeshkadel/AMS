export const config = { api: { bodyParser: false } };

const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const FORWARD_HEADERS = [
  "accept",
  "content-type",
  "cookie",
  "origin",
  "user-agent",
  "x-forwarded-for",
  "x-real-ip",
  "x-requested-with",
  "x-client-info",
];

async function readBody(req, method) {
  if (method === "GET" || method === "HEAD") return undefined;
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

export default async function handler(req, res) {
  const method = String(req.method || "GET").toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    res.setHeader("Allow", [...ALLOWED_METHODS].join(", "));
    return res.status(405).json({ error: "Method not allowed." });
  }

  const base = String(process.env.AMS_API_URL || "").replace(/\\/+$/, "");
  const apiKey = process.env.AMS_SUPABASE_ANON_KEY || process.env.AMS_SUPABASE_PUBLISHABLE_KEY;
  if (!base || !apiKey) {
    return res.status(503).json({
      error: "The AMS API proxy is not configured.",
      code: "AMS_API_NOT_CONFIGURED",
    });
  }

  const incoming = new URL(req.url || "/", "https://ams-proxy.invalid");
  const suffix = incoming.pathname.replace(/^\\/api(?=\\/|$)/, "");
  if (!suffix || suffix === "/") {
    return res.status(404).json({ error: "API route not found." });
  }

  const headers = new Headers();
  for (const name of FORWARD_HEADERS) {
    const value = req.headers?.[name];
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  headers.set("apikey", apiKey);

  try {
    const upstream = await fetch(`${base}/api${suffix}${incoming.search}`, {
      method,
      headers,
      body: await readBody(req, method),
      redirect: "manual",
      cache: "no-store",
    });

    res.status(upstream.status);
    for (const name of [
      "content-type",
      "cache-control",
      "content-disposition",
      "retry-after",
      "x-content-type-options",
    ]) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }

    const cookies = typeof upstream.headers.getSetCookie === "function"
      ? upstream.headers.getSetCookie()
      : (upstream.headers.get("set-cookie") ? [upstream.headers.get("set-cookie")] : []);
    if (cookies.length) res.setHeader("Set-Cookie", cookies);

    return res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (error) {
    console.error("[AMS API Proxy]", error instanceof Error ? error.message : String(error));
    return res.status(502).json({
      error: "The hosted AMS API could not be reached.",
      code: "AMS_UPSTREAM_UNAVAILABLE",
    });
  }
}
