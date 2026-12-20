// YJP Diwali Mixer RSVP — Cloudflare Worker + D1.
//
// Public:   GET /            RSVP form (static); GET /edit#<token> edit page
//           POST /api/rsvp   create an RSVP (one per email) -> private edit link
//           POST /api/rsvp/lookup | update | cancel   (require the edit token)
// Organizer: GET /admin      sign-in + dashboard (static shell, holds no data)
//           POST /api/admin/login | /api/admin/logout
//           GET  /api/admin/rsvps      JSON   (session required)
//           GET  /api/admin/rsvps.csv  CSV    (session required)
//           POST /api/admin/delete     remove an RSVP by email (session required)
//
// Auth: one shared organizer password stored only as the ADMIN_PASSWORD secret.
// A correct password yields an HMAC-signed, HttpOnly, Secure, SameSite=Strict
// cookie valid 12h. The signing key is derived from the password, so rotating
// the password signs everyone out. If the secret is missing or short, every
// admin request is refused (fail closed).

const DIETS = ["jain", "vegetarian", "vegan", "none"];
const SESSION_TTL = 12 * 60 * 60; // seconds
const RSVP_LIMIT = { max: 20, window: 3600 }; // per IP
const LOGIN_LIMIT = { max: 8, window: 900 }; // failed attempts per IP
const MIN_PASSWORD_LEN = 12;

const enc = new TextEncoder();

export default {
  async fetch(request, env) {
    let res;
    try {
      res = await route(request, env);
    } catch (err) {
      console.error(err);
      res = json({ error: "Something went wrong. Please try again." }, 500);
    }
    return withSecurityHeaders(res);
  },
};

async function route(request, env) {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method;

  const PUBLIC = {
    "/api/rsvp": submitRsvp,
    "/api/rsvp/lookup": lookupRsvp,
    "/api/rsvp/update": updateRsvp,
    "/api/rsvp/cancel": cancelRsvp,
  };
  if (PUBLIC[pathname]) {
    if (method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
    return PUBLIC[pathname](request, env);
  }

  if (pathname.startsWith("/api/admin/")) {
    if (!adminConfigured(env)) return json({ error: "Organizer access is not configured." }, 503);

    if (pathname === "/api/admin/login" && method === "POST") return login(request, env);
    if (pathname === "/api/admin/logout" && method === "POST") return logout();

    if (!(await isAuthed(request, env))) return json({ error: "Unauthorized" }, 401);

    if (pathname === "/api/admin/rsvps" && method === "GET") return listRsvps(env);
    if (pathname === "/api/admin/rsvps.csv" && method === "GET") return csvRsvps(env);
    if (pathname === "/api/admin/delete" && method === "POST") {
      if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
      return adminDelete(request, env);
    }
    return json({ error: "Not found" }, 404);
  }

  if (pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);

  // Static assets; /admin is served from admin.html by the assets layer.
  return env.ASSETS.fetch(request);
}

// ---------- public: RSVP ----------

// Each RSVP gets a private edit token, returned once as a link (/edit#<token>).
// Only its SHA-256 is stored, so a database leak does not leak edit links.
// The token is in the URL fragment, which browsers never send to the server
// or in Referer headers.

function validate(body, { needEmail }) {
  const name = clean(body.name);
  const email = clean(body.email).toLowerCase();
  const diets = Array.isArray(body.diets) ? [...new Set(body.diets.map(String))] : [];
  const guests = Number(body.guests);

  const errors = [];
  if (name.length < 1 || name.length > 100) errors.push("Please enter your name (up to 100 characters).");
  if (needEmail && (email.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email))) errors.push("Please enter a valid email.");
  if (diets.length === 0 || !diets.every((d) => DIETS.includes(d))) errors.push("Please choose at least one dietary option.");
  if (diets.includes("none") && diets.length > 1) errors.push("“No restrictions” can’t be combined with other options.");
  if (!Number.isInteger(guests) || guests < 1 || guests > 5) errors.push("Party size must be between 1 and 5.");
  return { errors, name, email, diets: diets.sort().join(","), guests };
}

async function submitRsvp(request, env) {
  const body = await readJson(request);
  if (!body) return json({ error: "Invalid request." }, 400);

  // Honeypot: real people never see or fill this field. Pretend success.
  if (typeof body.website === "string" && body.website.trim() !== "") {
    return json({ ok: true, editPath: "/edit" });
  }

  const v = validate(body, { needEmail: true });
  if (v.errors.length) return json({ error: v.errors.join(" ") }, 400);

  const ipKey = await clientKey(request, env);
  if (await overLimit(env, "rsvp", ipKey, RSVP_LIMIT)) {
    return json({ error: "Too many submissions from this network. Please try again later." }, 429);
  }
  await recordAttempt(env, "rsvp", ipKey);

  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = new Date().toISOString();
  // One RSVP per email: the primary key rejects a second insert atomically.
  const res = await env.DB.prepare(
    `INSERT INTO rsvps (email, name, diets, guests, created_at, updated_at, edit_hash)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6) ON CONFLICT(email) DO NOTHING`
  ).bind(v.email, v.name, v.diets, v.guests, now, await sha256(token)).run();

  if (!res.meta.changes) {
    return json({
      error: "This email has already RSVP'd. Use your private edit link to change or cancel it, or ask an organizer to remove it so you can RSVP again.",
    }, 409);
  }
  return json({ ok: true, editPath: `/edit#${token}` });
}

async function rsvpByToken(request, env) {
  const body = await readJson(request);
  const token = body && typeof body.token === "string" ? body.token : "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { body, row: null };
  const row = await env.DB.prepare(
    "SELECT email, name, diets, guests, updated_at FROM rsvps WHERE edit_hash = ?1"
  ).bind(await sha256(token)).first();
  return { body, row, hash: await sha256(token) };
}

const LINK_GONE = { error: "This edit link isn't valid. The RSVP may have been cancelled." };

async function lookupRsvp(request, env) {
  const { row } = await rsvpByToken(request, env);
  if (!row) return json(LINK_GONE, 404);
  return json({ rsvp: row }, 200, { "Cache-Control": "no-store" });
}

async function updateRsvp(request, env) {
  const { body, row, hash } = await rsvpByToken(request, env);
  if (!row) return json(LINK_GONE, 404);
  const v = validate(body, { needEmail: false }); // email is the identity; not editable
  if (v.errors.length) return json({ error: v.errors.join(" ") }, 400);
  await env.DB.prepare(
    "UPDATE rsvps SET name = ?1, diets = ?2, guests = ?3, updated_at = ?4 WHERE edit_hash = ?5"
  ).bind(v.name, v.diets, v.guests, new Date().toISOString(), hash).run();
  return json({ ok: true });
}

async function cancelRsvp(request, env) {
  const { row, hash } = await rsvpByToken(request, env);
  if (!row) return json(LINK_GONE, 404);
  await env.DB.prepare("DELETE FROM rsvps WHERE edit_hash = ?1").bind(hash).run();
  return json({ ok: true });
}

async function recordAttempt(env, kind, key) {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO attempts (kind, key, ts) VALUES (?1, ?2, ?3)").bind(kind, key, epoch()),
    env.DB.prepare("DELETE FROM attempts WHERE ts < ?1").bind(epoch() - 86400),
  ]);
}

// ---------- organizer ----------

function adminConfigured(env) {
  return typeof env.ADMIN_PASSWORD === "string" && env.ADMIN_PASSWORD.length >= MIN_PASSWORD_LEN;
}

async function login(request, env) {
  if (!sameOrigin(request)) return json({ error: "Bad origin" }, 403);
  const ipKey = await clientKey(request, env);
  if (await overLimit(env, "login_fail", ipKey, LOGIN_LIMIT)) {
    return json({ error: "Too many failed attempts. Try again in 15 minutes." }, 429);
  }

  const body = await readJson(request);
  const supplied = body && typeof body.password === "string" ? body.password : "";
  if (!(await passwordMatches(supplied, env.ADMIN_PASSWORD))) {
    await env.DB.prepare("INSERT INTO attempts (kind, key, ts) VALUES ('login_fail', ?1, ?2)")
      .bind(ipKey, epoch()).run();
    return json({ error: "Incorrect password." }, 401);
  }

  const exp = epoch() + SESSION_TTL;
  const token = `${exp}.${await sign(env, `session:${exp}`)}`;
  return json({ ok: true }, 200, {
    "Set-Cookie": `yjp_session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL}`,
  });
}

function logout() {
  return json({ ok: true }, 200, {
    "Set-Cookie": "yjp_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
  });
}

async function isAuthed(request, env) {
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(/(?:^|;\s*)yjp_session=(\d+)\.([A-Za-z0-9_-]+)/);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!Number.isFinite(exp) || exp < epoch()) return false;
  const expected = await sign(env, `session:${exp}`);
  return safeEqual(m[2], expected);
}

async function adminDelete(request, env) {
  const body = await readJson(request);
  const email = body && typeof body.email === "string" ? body.email.toLowerCase() : "";
  const res = await env.DB.prepare("DELETE FROM rsvps WHERE email = ?1").bind(email).run();
  if (!res.meta.changes) return json({ error: "No RSVP with that email." }, 404);
  return json({ ok: true });
}

async function fetchAll(env) {
  const { results } = await env.DB.prepare(
    "SELECT name, email, diets, guests, created_at, updated_at FROM rsvps ORDER BY created_at"
  ).all();
  return results;
}

async function listRsvps(env) {
  return json({ rsvps: await fetchAll(env) }, 200, { "Cache-Control": "no-store" });
}

async function csvRsvps(env) {
  const rows = await fetchAll(env);
  const header = ["Name", "Email", "Dietary needs", "Party size", "First submitted (UTC)", "Last updated (UTC)"];
  const lines = [header, ...rows.map((r) => [r.name, r.email, r.diets, r.guests, r.created_at, r.updated_at])]
    .map((cols) => cols.map(csvCell).join(","));
  return new Response("\uFEFF" + lines.join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="yjp-diwali-mixer-rsvps.csv"',
      "Cache-Control": "no-store",
    },
  });
}

// Quote every cell, and neutralise spreadsheet formulas (=, +, -, @, tab, CR)
// so a guest can't plant a formula that runs when an organizer opens the CSV.
function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

// ---------- crypto / helpers ----------

async function hmacKey(env) {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode("yjp-session-v1:" + env.ADMIN_PASSWORD));
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(env, msg) {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(msg));
  return b64url(sig);
}

async function passwordMatches(supplied, actual) {
  // Compare fixed-length digests in constant time; never compare raw strings.
  const key = await crypto.subtle.importKey(
    "raw", crypto.getRandomValues(new Uint8Array(32)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const [a, b] = await Promise.all([
    crypto.subtle.sign("HMAC", key, enc.encode(supplied)),
    crypto.subtle.sign("HMAC", key, enc.encode(actual)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function safeEqual(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}

async function sha256(text) {
  return b64url(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

async function clientKey(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  return (await sign(env, "ip:" + ip)).slice(0, 22);
}

async function overLimit(env, kind, key, { max, window }) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM attempts WHERE kind = ?1 AND key = ?2 AND ts > ?3")
    .bind(kind, key, epoch() - window).first();
  return (row?.n ?? 0) >= max;
}

function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
}

async function readJson(request) {
  if (!(request.headers.get("Content-Type") || "").includes("application/json")) return null;
  const text = await request.text();
  if (text.length > 4096) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function clean(v) {
  return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
}

function epoch() { return Math.floor(Date.now() / 1000); }

function b64url(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

function withSecurityHeaders(res) {
  const r = new Response(res.body, res);
  r.headers.set("Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  r.headers.set("X-Content-Type-Options", "nosniff");
  r.headers.set("Referrer-Policy", "no-referrer");
  r.headers.set("X-Frame-Options", "DENY");
  r.headers.set("Strict-Transport-Security", "max-age=31536000");
  r.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return r;
}
