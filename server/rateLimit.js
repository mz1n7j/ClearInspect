// Postgres-backed rate limiter + daily AI spend cap. Memory backend is for tests only
// (RATE_LIMIT_BACKEND=memory). Production fails closed if the table/upsert is unavailable.
const { safeLog } = require("./privacy/log");

const crypto = require("crypto");
const net = require("net");

const mem = new Map(); // key -> { windowStart, count }
const spendMem = new Map(); // yyyy-mm-dd -> usd

function windowStart(windowMs, now = Date.now()) {
  return new Date(Math.floor(now / windowMs) * windowMs).toISOString();
}

// IP addresses and email addresses are personal data: never store a raw IPv4/IPv6 address or email in api_rate_limits.key.
// Callers build IP keys as clientKey() -> "ip:<addr>" (stored as "<bucket>:ip:<addr>") or pass "ip:<addr>"
// directly (VAL request_create_ip). The address part is replaced by a keyed HMAC (BLIND_INDEX_KEY_B64),
// truncated to 32 hex chars and prefixed with "h". Namespace prefixes stay readable, and the mapping is
// deterministic, so the same IP always lands in the same bucket. Any bare IPv4/IPv6 elsewhere in the key is
// hashed too (defense in depth).
// Without BLIND_INDEX_KEY_B64: memory backend (tests only) falls back to a plain SHA-256; the Postgres
// backend fails closed (never writes a raw IP, never uses an unkeyed hash).
const IPV4_RX = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;

function keyedDigest(msg) {
  if (process.env.BLIND_INDEX_KEY_B64) {
    const k = Buffer.from(process.env.BLIND_INDEX_KEY_B64, "base64");
    if (k.length !== 32) throw new Error("BLIND_INDEX_KEY_B64 must be 32 bytes");
    return "h" + crypto.createHmac("sha256", k).update(msg).digest("hex").slice(0, 32);
  }
  if (process.env.RATE_LIMIT_BACKEND === "memory") return "h" + crypto.createHash("sha256").update(msg).digest("hex").slice(0, 32);
  throw new Error("BLIND_INDEX_KEY_B64 not configured");
}

function ipDigest(ip) {
  const norm = String(ip).trim().toLowerCase().replace(/^\[|\]$/g, "");
  return keyedDigest("rate_limit_ip:" + norm);
}

// "user:<email>" or "<prefix>:user:<email>" (api/auth.js rate-limits by submitted email).
// User-id keys (no "@") are left unchanged.
function emailKeyMatch(key) {
  const str = String(key == null ? "" : key);
  const segments = str.split(":");
  for (let i = 0; i < segments.length - 1; i++) {
    if (segments[i] !== "user") continue;
    const value = segments.slice(i + 1).join(":");
    if (value.includes("@")) {
      const prefix = i === 0 ? "" : segments.slice(0, i).join(":") + ":";
      return [str, prefix, value];
    }
  }
  return null;
}

const bareIp = (v) => String(v).trim().replace(/^\[|\]$/g, "");
const isIp = (v) => net.isIP(bareIp(v)) !== 0;

function hashIpsInKey(key) {
  let out = String(key == null ? "" : key);
  // Email addresses are personal data too. Hash the whole address before looking for IPs inside it.
  const e = emailKeyMatch(out);
  if (e && (e[1] === "" || e[1].endsWith(":"))) {
    return e[1] + "user:" + keyedDigest("rate_limit_email:" + e[2].trim().toLowerCase());
  }
  // Whole key is an address.
  if (isIp(out)) return ipDigest(out);
  // "<prefix>ip:<addr>" or "ip:<addr>": hash everything after the "ip:" marker when it is an address.
  const m = out.match(/^(.*(?:^|:)ip:)(.+)$/s);
  if (m && isIp(m[2])) return m[1] + ipDigest(m[2]);
  // Defense in depth: bare IPv4 anywhere.
  out = out.replace(IPV4_RX, (x) => (net.isIP(x) === 4 ? ipDigest(x) : x));
  // Defense in depth: a colon-separated tail that is an IPv6 address.
  if (out.includes(":")) {
    const parts = out.split(":");
    for (let i = 1; i < parts.length; i++) {
      const tail = parts.slice(i).join(":");
      if (net.isIP(tail) === 6) return parts.slice(0, i).join(":") + ":" + ipDigest(tail);
    }
  }
  return out;
}

async function rateLimit({ SB, SK, bucket, key, limit, windowMs }) {
  const useMem = process.env.RATE_LIMIT_BACKEND === "memory";
  let safeKey;
  try {
    const raw = String(key || "");
    const e = emailKeyMatch(raw);
    // Normalize and hash email keys in full, before truncating, so trimming and case folding are consistent.
    safeKey = e && (e[1] === "" || e[1].endsWith(":")) ? hashIpsInKey(raw) : hashIpsInKey(raw.slice(0, 200));
  }
  catch (_) {
    safeLog("error", "rate limit key hashing unavailable", { route: bucket, code: "RATE_LIMIT_KEY_HASH_UNAVAILABLE" });
    return { ok: false, unavailable: true };
  }
  const k = `${bucket}:${safeKey}`;
  const start = windowStart(windowMs);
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
module.exports = { rateLimit, clientKey, hashIpsInKey, spendCapUsd, addAiSpend, windowStart, resetMemory };
