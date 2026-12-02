const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGIN || "")
    .split(",")
    .map(s => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

function reply(data, status, headers) {
  return new Response(JSON.stringify(data), { status, headers: Object.assign({ "Content-Type": "application/json" }, headers) });
}

async function google(url, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString()
  });
  let data = {};
  try {
    data = await res.json();
  } catch (e) {
    data = {};
  }
  return { ok: res.ok, status: res.status, data };
}

function tokenReply(r, withRefresh, headers) {
  if (!r.ok) return reply({ error: r.data.error || "token_error", error_description: r.data.error_description || "" }, r.status === 400 || r.status === 401 ? 400 : 502, headers);
  const out = { access_token: r.data.access_token, expires_in: r.data.expires_in, scope: r.data.scope, token_type: r.data.token_type };
  if (withRefresh && r.data.refresh_token) out.refresh_token = r.data.refresh_token;
  return reply(out, 200, headers);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const allowed = allowedOrigins(env);
    const originOk = allowed.includes(origin);
    const headers = {
      "Access-Control-Allow-Origin": originOk ? origin : "null",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Cache-Control": "no-store",
      Vary: "Origin"
    };

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

    if (request.method === "GET" && url.pathname === "/health") {
      return reply({ ok: true, configured: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && allowed.length) }, 200, headers);
    }

    if (!originOk) return reply({ error: "forbidden_origin" }, 403, headers);
    if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405, headers);
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return reply({ error: "worker_not_configured" }, 500, headers);

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return reply({ error: "bad_json" }, 400, headers);
    }
    const str = v => (typeof v === "string" ? v : "");

    if (url.pathname === "/token") {
      const code = str(body.code);
      const verifier = str(body.code_verifier);
      const redirectUri = str(body.redirect_uri);
      let redirectOrigin = "";
      try {
        redirectOrigin = new URL(redirectUri).origin;
      } catch (e) {
        redirectOrigin = "";
      }
      if (!code || !verifier || !allowed.includes(redirectOrigin)) return reply({ error: "bad_request" }, 400, headers);
      const r = await google(GOOGLE_TOKEN, {
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri
      });
      return tokenReply(r, true, headers);
    }

    if (url.pathname === "/refresh") {
      const refresh = str(body.refresh_token);
      if (!refresh) return reply({ error: "bad_request" }, 400, headers);
      const r = await google(GOOGLE_TOKEN, {
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: refresh
      });
      return tokenReply(r, false, headers);
    }

    if (url.pathname === "/revoke") {
      const t = str(body.token);
      if (!t) return reply({ error: "bad_request" }, 400, headers);
      await google(GOOGLE_REVOKE, { token: t });
      return reply({ ok: true }, 200, headers);
    }

    return reply({ error: "not_found" }, 404, headers);
  }
};
