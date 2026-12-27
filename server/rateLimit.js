// Postgres-backed rate limiter + daily AI spend cap. Memory backend is for tests only
// (RATE_LIMIT_BACKEND=memory). Production fails closed if the table/upsert is unavailable.
const { safeLog } = require("./privacy/log");

const mem = new Map(); // key -> { windowStart, count }
const spendMem = new Map(); // yyyy-mm-dd -> usd

function windowStart(windowMs, now = Date.now()) {
  return new Date(Math.floor(now / windowMs) * windowMs).toISOString();
}

async function rateLimit({ SB, SK, bucket, key, limit, windowMs }) {
  const k = `${bucket}:${String(key || "").slice(0, 200)}`;
  const start = windowStart(windowMs);
  const useMem = process.env.RATE_LIMIT_BACKEND === "memory";
  if (useMem) {
    const slot = mem.get(k);
    if (!slot || slot.windowStart !== start) mem.set(k, { windowStart: start, count: 1 });
    else slot.count += 1;
    const count = mem.get(k).count;
    return { ok: count <= limit, count, limit };
  }
  if (!SB || !SK) return { ok: false, unavailable: true };
  try {
    const hdr = { apikey: SK, Authorization: `Bearer ${SK}`, "Content-Type": "application/json", Prefer: "return=representation,resolution=merge-duplicates" };
    const get = await fetch(`${SB}/rest/v1/api_rate_limits?bucket=eq.${encodeURIComponent(bucket)}&key=eq.${encodeURIComponent(k)}&window_start=eq.${encodeURIComponent(start)}&select=count`, { headers: hdr });
    const rows = get.ok ? await get.json() : [];
    const current = Array.isArray(rows) && rows[0] ? Number(rows[0].count) || 0 : 0;
    const next = current + 1;
    const up = await fetch(`${SB}/rest/v1/api_rate_limits?on_conflict=bucket,key,window_start`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ bucket, key: k, window_start: start, count: next }),
    });
    if (!up.ok && !get.ok) return { ok: false, unavailable: true };
    return { ok: next <= limit, count: next, limit };
  } catch (_) {
    safeLog("error", "rate limit backend failed", { route: bucket, code: "RATE_LIMITER_UNAVAILABLE" });
    return { ok: false, unavailable: true };
  }
}

function clientKey(req, userId) {
  const ip = String((req && req.headers && (req.headers["x-forwarded-for"] || req.headers["x-real-ip"])) || "").split(",")[0].trim() || "unknown";
  return userId ? `user:${userId}` : `ip:${ip}`;
}

function todayUtc() { return new Date().toISOString().slice(0, 10); }

function spendCapUsd() {
  const n = Number(process.env.AI_DAILY_SPEND_CAP_USD);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function addAiSpend({ SB, SK, usd }) {
  const cap = spendCapUsd();
  const day = todayUtc();
  const amt = Number(usd) || 0;
  const useMem = process.env.RATE_LIMIT_BACKEND === "memory";
  if (useMem) {
    const next = (spendMem.get(day) || 0) + amt;
    if (cap != null && next > cap) return { ok: false, spent: spendMem.get(day) || 0, cap };
    spendMem.set(day, next);
    return { ok: true, spent: next, cap };
  }
  if (!SB || !SK) return { ok: false, unavailable: true };
  try {
    const hdr = { apikey: SK, Authorization: `Bearer ${SK}`, "Content-Type": "application/json", Prefer: "return=representation" };
    const get = await fetch(`${SB}/rest/v1/ai_spend_daily?day=eq.${day}&select=spent_usd`, { headers: hdr });
    const rows = get.ok ? await get.json() : [];
    const current = Array.isArray(rows) && rows[0] ? Number(rows[0].spent_usd) || 0 : 0;
    const next = current + amt;
    if (cap != null && next > cap) return { ok: false, spent: current, cap };
    const up = await fetch(`${SB}/rest/v1/ai_spend_daily?on_conflict=day`, {
      method: "POST",
      headers: { ...hdr, Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify({ day, spent_usd: next }),
    });
    if (!up.ok && !get.ok) return { ok: false, unavailable: true };
    return { ok: true, spent: next, cap };
  } catch (_) {
    return { ok: false, unavailable: true };
  }
}

function resetMemory() { mem.clear(); spendMem.clear(); }
module.exports = { rateLimit, clientKey, spendCapUsd, addAiSpend, windowStart, resetMemory };
