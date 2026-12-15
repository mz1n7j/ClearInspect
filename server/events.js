// Privacy-safe KPI event tracker.
// Not fire-and-forget: track() returns a promise that callers await before responding. The write is handed to
// waitUntil from @vercel/functions when running inside a Vercel request context (keeps the invocation alive
// after the response); otherwise the caller waits for the write, bounded by a short timeout (EVENTS_TRACK_TIMEOUT_MS,
// default 1500 ms). track() never rejects and never throws, so it can never break the response.
// Never persist emails, names, IPs, addresses, or any other PII.

const { safeLog } = require("./privacy/log");
const { billingEnabled } = require("./billing");
const { publicId } = require("./privacy/crypto");

const EVENT_TYPES = new Set([
  "signup_completed",
  "terms_accepted",
  "report_analyzed",
  "checkout_started",
  "checkout_completed",
  "subscription_started",
  "subscription_canceled",
]);

const BILLING_EVENT_TYPES = new Set([
  "checkout_started",
  "checkout_completed",
  "subscription_started",
  "subscription_canceled",
]);

// Minimal non-PII props only. Anything else is dropped.
const PROP_ALLOWLIST = new Set(["terms_version", "source", "saved", "plan", "interval", "report_public_id"]);

const FORBIDDEN_PROP_KEYS = new Set([
  "email", "name", "ip", "address", "phone", "firstname", "first_name", "lastname", "last_name",
  "full_name", "display_name", "license", "license_number", "license_no", "street", "city",
  "zip", "zipcode", "zip_code", "postal", "postal_code", "property_address", "buyer_email",
  "seller_email", "realtor_email", "user_agent", "ua", "ip_address", "client_ip",
  "x_forwarded_for", "authorization", "token", "password", "ssn", "dob", "date_of_birth",
  "photo", "face", "signature", "metadata", "hostname", "lat", "lon", "latitude", "longitude",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REPORT_PUBLIC_ID_RE = /^rpt_[A-Za-z0-9_-]{22}$/;
const USER_REF_RE = /^usr_[A-Za-z0-9_-]{22}$/;
// Enumerated prop values only, so free text (names, addresses, licenses) can never ride along in props.
const PROP_ENUMS = {
  source: new Set(["signup", "accept_terms", "analyze", "signup_checkout", "confirm_signup", "checkout", "cancel"]),
  plan: new Set(["free_beta"]),
  interval: new Set(["monthly", "yearly"]),
};
const TERMS_VERSION_RE = /^\d{1,2}(\.\d{1,2})?$/;
const EMAIL_RE = /@/;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

const ALLOWED_ROLES = new Set(["buyer", "seller", "realtor", "inspector", "admin", "dispute_analyst"]);

const pending = new Set();

function looksLikePiiKey(key) {
  const k = String(key).toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (FORBIDDEN_PROP_KEYS.has(k)) return true;
  if (/email|phone|address|street|ipaddr|lastname|firstname/.test(k)) return true;
  return false;
}

function sanitizeProp(key, v) {
  if (key === "report_public_id") return typeof v === "string" && REPORT_PUBLIC_ID_RE.test(v) ? v : undefined;
  if (key === "saved") return typeof v === "boolean" ? v : undefined;
  if (key === "terms_version") return typeof v === "string" && TERMS_VERSION_RE.test(v) ? v : undefined;
  if (PROP_ENUMS[key]) return typeof v === "string" && PROP_ENUMS[key].has(v) ? v : undefined;
  return undefined;
}

function sanitizeProps(props) {
  const out = {};
  if (!props || typeof props !== "object" || Array.isArray(props)) return out;
  for (const [key, value] of Object.entries(props)) {
    if (!PROP_ALLOWLIST.has(key) || looksLikePiiKey(key)) continue;
    const clean = sanitizeProp(key, value);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

// Only auth uuids are pseudonymized; anything else (emails, names, licenses) is dropped.
function sanitizeUserId(userId) {
  if (typeof userId !== "string") return null;
  const id = userId.trim();
  return UUID_RE.test(id) ? id.toLowerCase() : null;
}

// HMAC pseudonym usr_<22>. Null when the id is not a uuid or the HMAC key is missing (never store the raw uuid).
function userRef(userId) {
  const id = sanitizeUserId(userId);
  if (!id) return null;
  try {
    const ref = publicId("usr", id);
    return USER_REF_RE.test(ref) ? ref : null;
  } catch (_) { return null; }
}

function sanitizeRole(role) {
  if (typeof role !== "string") return null;
  const r = role.trim().toLowerCase();
  return ALLOWED_ROLES.has(r) ? r : null;
}

async function writeEvent(eventType, { userId, role, props } = {}) {
  if (!EVENT_TYPES.has(eventType)) {
    safeLog("error", "unknown event type dropped", { eventType: "unknown" });
    return;
  }
  if (BILLING_EVENT_TYPES.has(eventType) && !billingEnabled()) return;

  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) return;

  const row = {
    event_type: eventType,
    user_ref: userRef(userId),
    role: sanitizeRole(role),
    props: sanitizeProps(props),
  };

  const r = await fetch(`${SB}/rest/v1/events`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SK,
      Authorization: `Bearer ${SK}`,
      Prefer: "return=minimal",
    },
    body: JSON.stringify(row),
  });
  if (!r.ok) {
    safeLog("error", "event insert failed", { eventType, status: r.status });
  }
}

const VERCEL_CTX = Symbol.for("@vercel/request-context");

// Returns Vercel's waitUntil ONLY when a real Vercel request context is active and exposes waitUntil.
// @vercel/functions' waitUntil silently does nothing outside that context (local, tests, other hosts), so
// checking merely that the package loads would turn track() into fire-and-forget there.
function loadWaitUntil() {
  try {
    const ctx = globalThis[VERCEL_CTX] && typeof globalThis[VERCEL_CTX].get === "function" ? globalThis[VERCEL_CTX].get() : null;
    if (!ctx || typeof ctx.waitUntil !== "function") return null;
    const mod = require("@vercel/functions");
    return mod && typeof mod.waitUntil === "function" ? mod.waitUntil : null;
  } catch (_) { return null; }
}

function trackTimeoutMs() {
  const n = Number(process.env.EVENTS_TRACK_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10000) : 1500;
}

// Hand background work to waitUntil when on Vercel (returns true), else false so the caller does a bounded wait.
function deferToWaitUntil(p) {
  const waitUntil = loadWaitUntil();
  if (!waitUntil) return false;
  try { waitUntil(p); return true; } catch (_) { return false; }
}

// Wait for p at most ms. Never rejects.
async function boundedWait(p, ms) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, ms); if (timer.unref) timer.unref(); });
  try { await Promise.race([p, timeout]); } catch (_) {} finally { clearTimeout(timer); }
}

// Resolve with p's value, or with fallback after ms. Never rejects.
async function withTimeout(p, ms, fallback = null) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); if (timer.unref) timer.unref(); });
  try { return await Promise.race([Promise.resolve(p).catch(() => fallback), timeout]); } finally { clearTimeout(timer); }
}

// Start an event write without waiting. The returned promise always resolves.
function startEvent(eventType, payload = {}) {
  let p;
  try {
    p = Promise.resolve()
      .then(() => writeEvent(eventType, payload))
      .catch(() => {
        safeLog("error", "event track failed", { eventType: EVENT_TYPES.has(eventType) ? eventType : "unknown" });
      });
  } catch (_) { return Promise.resolve(); }
  pending.add(p);
  p.finally(() => pending.delete(p));
  return p;
}

// Keep background work alive after the response on Vercel (waitUntil); elsewhere wait for it, bounded by ms.
// Never throws.
async function settleBackground(p, ms = trackTimeoutMs()) {
  try {
    const work = Promise.resolve(p).catch(() => {});
    pending.add(work);
    work.finally(() => pending.delete(work));
    if (deferToWaitUntil(work)) return;
    await boundedWait(work, ms);
  } catch (_) {}
}

// Returns a promise that always resolves. Await it before sending the response.
async function track(eventType, payload = {}) {
  const p = startEvent(eventType, payload);
  if (deferToWaitUntil(p)) return;
  await boundedWait(p, trackTimeoutMs());
}

// Record several events at once: the writes run in parallel under ONE bounded wait (or one waitUntil).
// Never rejects.
async function trackMany(events) {
  let all;
  try {
    all = Promise.allSettled((Array.isArray(events) ? events : []).map(([eventType, payload]) => startEvent(eventType, payload || {})));
  } catch (_) { return; }
  if (deferToWaitUntil(all)) return;
  await boundedWait(all, trackTimeoutMs());
}

const USER_REF_ONLY_RE = /^usr_[A-Za-z0-9_-]{22}$/;

// Deletion-request support (for scripts/process-deletion-request.js on privacy-policy-backend / PR #7).
// Deletes every events row whose user_ref equals the given usr_ pseudonym. Accepts ONLY a usr_ ref, never a
// raw auth uuid, email or name, so callers must compute userRef(userId) first. Returns { ok, deleted } where
// deleted is the number of rows removed (null when unknown). Never throws. Dry-run callers should count with
// countEventsForUserRef instead.
async function deleteEventsForUserRef(userRef) {
  if (typeof userRef !== "string" || !USER_REF_ONLY_RE.test(userRef)) return { ok: false, deleted: 0, error: "INVALID_USER_REF" };
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) return { ok: false, deleted: 0, error: "SUPABASE_NOT_CONFIGURED" };
  try {
    const r = await fetch(`${SB}/rest/v1/events?user_ref=eq.${encodeURIComponent(userRef)}`, {
      method: "DELETE",
      headers: { apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "return=representation" },
    });
    if (!r.ok) {
      safeLog("error", "events delete failed", { status: r.status });
      return { ok: false, deleted: 0, error: `EVENTS_DELETE_FAILED_${r.status}` };
    }
    const body = await r.json().catch(() => null);
    return { ok: true, deleted: Array.isArray(body) ? body.length : null };
  } catch (_) {
    safeLog("error", "events delete failed", { status: 0 });
    return { ok: false, deleted: 0, error: "EVENTS_DELETE_FAILED" };
  }
}

// Count (no writes) the events rows for a usr_ pseudonym, for deletion-request dry runs.
async function countEventsForUserRef(userRef) {
  if (typeof userRef !== "string" || !USER_REF_ONLY_RE.test(userRef)) return { ok: false, count: 0, error: "INVALID_USER_REF" };
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) return { ok: false, count: 0, error: "SUPABASE_NOT_CONFIGURED" };
  try {
    const r = await fetch(`${SB}/rest/v1/events?user_ref=eq.${encodeURIComponent(userRef)}&select=id`, {
      headers: { apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "count=exact", Range: "0-0" },
    });
    if (!r.ok) return { ok: false, count: 0, error: `EVENTS_COUNT_FAILED_${r.status}` };
    const cr = r.headers && typeof r.headers.get === "function" ? (r.headers.get("content-range") || "") : "";
    const m = String(cr).match(/\/(\d+)/);
    const body = await r.json().catch(() => []);
    return { ok: true, count: m ? Number(m[1]) : (Array.isArray(body) ? body.length : 0) };
  } catch (_) { return { ok: false, count: 0, error: "EVENTS_COUNT_FAILED" }; }
}

// Retention support for events. OFF by default: nothing is deleted unless BOTH
// EVENTS_RETENTION_PURGE_ENABLED === "true" AND EVENTS_MAX_AGE_DAYS is a positive integer.
// No scheduled job calls this; it exists so retention can adopt it later. dryRun counts only.
function eventsMaxAgeDays() {
  const n = Number(process.env.EVENTS_MAX_AGE_DAYS);
  return Number.isInteger(n) && n > 0 ? n : null;
}
async function purgeEventsOlderThanMaxAge({ dryRun = true, now = new Date() } = {}) {
  const days = eventsMaxAgeDays();
  if (days == null) return { ok: true, enabled: false, purged: 0, reason: "EVENTS_MAX_AGE_DAYS_UNSET" };
  const cutoff = new Date(now.getTime() - days * 864e5).toISOString();
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) return { ok: false, enabled: false, purged: 0, reason: "SUPABASE_NOT_CONFIGURED" };
  const enabled = process.env.EVENTS_RETENTION_PURGE_ENABLED === "true";
  try {
    if (dryRun || !enabled) {
      const r = await fetch(`${SB}/rest/v1/events?created_at=lt.${encodeURIComponent(cutoff)}&select=id`, {
        headers: { apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "count=exact", Range: "0-0" },
      });
      if (!r.ok) return { ok: false, enabled, purged: 0, cutoff, reason: `EVENTS_COUNT_FAILED_${r.status}` };
      const cr = r.headers && typeof r.headers.get === "function" ? (r.headers.get("content-range") || "") : "";
      const m = String(cr).match(/\/(\d+)/);
      return { ok: true, enabled, dryRun: true, cutoff, would_purge: m ? Number(m[1]) : 0, purged: 0 };
    }
    const r = await fetch(`${SB}/rest/v1/events?created_at=lt.${encodeURIComponent(cutoff)}`, {
      method: "DELETE",
      headers: { apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "return=representation" },
    });
    if (!r.ok) return { ok: false, enabled, purged: 0, cutoff, reason: `EVENTS_DELETE_FAILED_${r.status}` };
    const body = await r.json().catch(() => null);
    return { ok: true, enabled, dryRun: false, cutoff, purged: Array.isArray(body) ? body.length : null };
  } catch (_) { return { ok: false, enabled, purged: 0, reason: "EVENTS_RETENTION_FAILED" }; }
}

async function flushEvents() {
  await Promise.allSettled([...pending]);
}

module.exports = {
  track,
  trackMany,
  startEvent,
  settleBackground,
  withTimeout,
  trackTimeoutMs,
  loadWaitUntil,
  flushEvents,
  deleteEventsForUserRef,
  countEventsForUserRef,
  purgeEventsOlderThanMaxAge,
  eventsMaxAgeDays,
  sanitizeProps,
  sanitizeUserId,
  userRef,
  EVENT_TYPES,
  BILLING_EVENT_TYPES,
  PROP_ALLOWLIST,
  FORBIDDEN_PROP_KEYS,
};
