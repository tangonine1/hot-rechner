// Password protection for the practice pages (/uebung/, /kosten/), checked on the server.
//
// The password is the Cloudflare secret PRACTICE_PASSWORD (never in this repo). It has to be set where the site
// runs: Workers → hot-rechner → Settings → Variables and Secrets, and for hot.emb500.de (Pages) in
// Pages → hot-rechner → Settings → Variables and Secrets. Without the secret the pages stay closed.
//
// Login: POST /login (form) → cookie "hot_practice" = HMAC-SHA256(password, "hot-practice-v1"), HttpOnly, 30 days.
// Changing the password logs everybody out. Used by src/worker.js and by the Pages Functions in functions/.

const COOKIE = "hot_practice";
const MAX_AGE = 30 * 24 * 3600;
const PROTECTED = [/^\/uebung(\/|$)/, /^\/kosten(\/|$)/];

export const isProtected = (path) => PROTECTED.some((re) => re.test(path));
export const isLoginPath = (path) => path === "/login" || path === "/login/" || path === "/logout";

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameString(a, b) {   // constant time for equal lengths
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const validToken = (secret) => hmacHex(secret, "hot-practice-v1");

function cookieValue(request) {
  const m = (request.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + COOKIE + "=([0-9a-f]{64})"));
  return m ? m[1] : "";
}

function safeNext(n) {
  return typeof n === "string" && /^\/(uebung|kosten)(\/[^\s\\]*)?(\?[^\s\\]*)?$/.test(n) && !n.startsWith("//") ? n : "/uebung/";
}

/** Returns a Response (redirect to login / closed page) or null when the request may pass. */
export async function practiceGate(request, env) {
  const url = new URL(request.url);
  if (!isProtected(url.pathname)) return null;
  const secret = env.PRACTICE_PASSWORD;
  if (!secret) return page(503, "closed", "");
  if (sameString(cookieValue(request), await validToken(secret))) return null;
  const next = url.pathname + url.search;
  return new Response(null, { status: 303, headers: { location: "/login?next=" + encodeURIComponent(next), "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });
}

/** Adds the no-index header to a protected page that was let through. */
export function markPrivate(response) {
  const r = new Response(response.body, response);
  r.headers.set("x-robots-tag", "noindex, nofollow");
  r.headers.set("cache-control", "private, no-store");
  return r;
}

/** GET/POST /login, GET /logout */
export async function handleLogin(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/logout") {
    return new Response(null, { status: 303, headers: { location: "/", "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`, "cache-control": "no-store" } });
  }
  const secret = env.PRACTICE_PASSWORD;
  if (!secret) return page(503, "closed", "");
  if (request.method !== "POST") return page(200, "form", safeNext(url.searchParams.get("next")));

  let form;
  try { form = await request.formData(); } catch { return page(400, "form", "/uebung/"); }
  const next = safeNext(String(form.get("next") || ""));
  if (env.LOGIN_LIMIT) {   // Workers rate limit (wrangler.jsonc); Pages has none
    const ip = request.headers.get("cf-connecting-ip") || "?";
    const { success } = await env.LOGIN_LIMIT.limit({ key: ip });
    if (!success) return page(429, "slow", next);
  }
  const given = String(form.get("password") || "");
  // compare HMACs, not the passwords, so length and content of the secret do not leak through timing
  const [a, b] = await Promise.all([hmacHex(given, "cmp"), hmacHex(secret, "cmp")]);
  if (!sameString(a, b)) return page(401, "wrong", next);
  return new Response(null, {
    status: 303,
    headers: { location: next, "cache-control": "no-store", "set-cookie": `${COOKIE}=${await validToken(secret)}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax` },
  });
}

const TXT = {
  title: "HOT-Rechner – Übung · Practice",
  lead: "Übungsseite und Kostenvergleich – nur mit Zugang. · Practice page and cost comparison – access by invitation.",
  pw: "Passwort · Password",
  go: "Anmelden · Sign in",
  wrong: "Passwort falsch. · Wrong password.",
  slow: "Zu viele Versuche, bitte eine Minute warten. · Too many attempts, please wait a minute.",
  closed: "Der Zugang ist noch nicht eingerichtet. · Access has not been set up yet.",
  note: "Nur zur Übung – nicht für den Flugbetrieb. · For practice only – not for flight operations.",
};

function page(status, mode, next) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const msg = mode === "wrong" ? TXT.wrong : mode === "slow" ? TXT.slow : mode === "closed" ? TXT.closed : "";
  const form = mode === "closed" ? "" : `<form method="post" action="/login">
  <input type="hidden" name="next" value="${esc(next)}">
  <label for="pw">${TXT.pw}</label>
  <input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
  <button type="submit">${TXT.go}</button>
</form>`;
  const html = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${TXT.title}</title>
<style>
:root{color-scheme:dark;--night:#0a131c;--panel:#132232;--line:#223447;--ink:#e9eff5;--soft:#a9b8c6;--flood:#ffd68a;--t1:#f39a3a;--t2:#e4d27a;--t3:#f2e22e;--t4:#34b277}
*{box-sizing:border-box}html,body{background:var(--night)}
body{margin:0;color:var(--ink);font:17px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:0 16px}
main{max-width:26rem;margin:12vh auto 40px}
.logo{display:flex;align-items:center;gap:10px;font:700 18px/1 system-ui,sans-serif;color:var(--ink);text-decoration:none;margin-bottom:22px}
.logo i{display:block;width:26px;height:26px;border-radius:7px;background:conic-gradient(var(--t4) 0 25%,var(--t1) 0 50%,var(--t2) 0 75%,var(--t3) 0)}
p{color:var(--soft);margin:0 0 16px}
form{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:18px;display:grid;gap:10px}
label{color:var(--soft);font-size:15px}
input{background:var(--night);color:var(--ink);border:1px solid var(--line);border-radius:8px;font:600 17px/1 system-ui,sans-serif;padding:12px}
button{background:var(--flood);color:#1a1300;border:0;border-radius:8px;font:700 16px/1 system-ui,sans-serif;padding:13px;cursor:pointer}
input:focus-visible,button:focus-visible{outline:2px solid var(--flood);outline-offset:3px}
.err{color:var(--t1);font-weight:600}
small{display:block;margin-top:18px;color:var(--soft);font-size:13px}
</style></head><body><main>
<a class="logo" href="/"><i aria-hidden="true"></i>HOT-Rechner</a>
<p>${TXT.lead}</p>
${msg ? `<p class="err" role="alert">${msg}</p>` : ""}
${form}
<small>${TXT.note}</small>
</main></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });
}
