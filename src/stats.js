// Anonymous usage counters of the apps (POST /api/count) and the weekly summary mail.
//
// The app sends only: what happened (event), where the Pro window was opened (source), platform, app version,
// plan and whether a free trial was offered. No device number, no account, no location, no IP is stored.
// Storage: KV "FLEET", key "stat:YYYY-MM-DD" -> {"<event>|<detail>|<platform>": count}, kept 400 days.
// Counting is read-modify-write and may lose a count when two requests arrive at the same moment: good enough
// for trends. Every Monday 07:00 UTC (cron in wrangler.jsonc) the totals of the last 7 days are mailed to REPORT_TO.

import { brevo } from "./report.js";

const EVENTS = new Set(["open", "paywall", "buy_start", "buy_done"]);
const SOURCES = new Set(["fluid", "type3", "dshot", "log", "snowtam", "badge", "banner", "fleet", "data", "other"]);
const PLATFORMS = new Set(["android", "ios"]);
const PLANS = new Set(["year", "month"]);
const TTL = 400 * 24 * 3600;

const ok = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

export async function handleCount(request, env) {
  if (request.method !== "POST") return new Response("method", { status: 405 });
  // Same simple per-IP limit as the FAQ assistant (the IP is only used for the limit, not stored)
  if (env.COUNT_LIMIT) {
    const { success } = await env.COUNT_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") || "x" });
    if (!success) return ok();
  }
  let b;
  try { b = await request.json(); } catch { return new Response("body", { status: 400 }); }
  const event = String(b.event || ""), platform = String(b.platform || "");
  if (!EVENTS.has(event) || !PLATFORMS.has(platform)) return new Response("input", { status: 400 });
  let detail = "-";
  if (event === "paywall") detail = SOURCES.has(String(b.source)) ? String(b.source) : "other";
  if (event === "buy_start" || event === "buy_done") {
    detail = (PLANS.has(String(b.plan)) ? String(b.plan) : "other") + (b.trial === true ? "+trial" : "");
  }
  const version = /^\d+\.\d+(\.\d+)?$/.test(String(b.version || "")) ? String(b.version) : "?";

  const day = new Date().toISOString().slice(0, 10);
  const key = "stat:" + day;
  const all = (await env.FLEET.get(key, "json")) || {};
  for (const k of [`${event}|${detail}|${platform}`, `version|${version}|${platform}`].slice(0, event === "open" ? 2 : 1)) {
    all[k] = (all[k] || 0) + 1;
  }
  await env.FLEET.put(key, JSON.stringify(all), { expirationTtl: TTL });
  return ok();
}

/** Totals of the last [days] days (today included), as {key: count}. */
async function totals(env, days) {
  const sum = {};
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const m = (await env.FLEET.get("stat:" + d, "json")) || {};
    for (const [k, v] of Object.entries(m)) sum[k] = (sum[k] || 0) + v;
  }
  return sum;
}

const LABEL = {
  open: "App geöffnet (Geräte-Tage)", paywall: "Pro-Fenster gezeigt", buy_start: "Kauf begonnen", buy_done: "Kauf abgeschlossen",
  version: "App-Version (bei App-Start)",
};

/** Weekly mail (cron Monday): what the apps counted in the last 7 days. */
export async function weeklyStats(env) {
  const t = await totals(env, 7);
  const groups = {};
  for (const [k, v] of Object.entries(t)) {
    const [event, detail, platform] = k.split("|");
    (groups[event] ||= []).push(`  ${detail === "-" ? "" : detail + ", "}${platform}: ${v}`);
  }
  const sumOf = (e) => Object.entries(t).filter(([k]) => k.startsWith(e + "|")).reduce((a, [, v]) => a + v, 0);
  const lines = ["open", "paywall", "buy_start", "buy_done", "version"]
    .map((e) => `${LABEL[e]}: ${e === "version" ? "" : sumOf(e)}\n${(groups[e] || ["  –"]).sort().join("\n")}`);
  const to = String(env.REPORT_TO || "").split(",").map((e) => ({ email: e.trim() })).filter((e) => e.email);
  if (!env.BREVO_API_KEY || !to.length) return;
  await brevo(env, {
    to,
    subject: `[HOT-App] Nutzungszahlen der letzten 7 Tage`,
    textContent: `Anonyme Zähler aus den Apps (ohne Geräte-ID), letzte 7 Tage bis heute.\n` +
      `„App geöffnet“ zählt jedes Gerät höchstens einmal pro Tag.\n\n` + lines.join("\n\n") +
      `\n\nKäufe zählen hier nur, wenn die App sie meldet; maßgeblich bleiben App Store Connect und Play Console.`,
  });
}
