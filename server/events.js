// Privacy-safe KPI event tracker.
// Fire-and-forget: callers must not await, and a failure must never fail the request.
// Never persist emails, names, IPs, addresses, or any other PII.

const { safeLog } = require("./privacy/log");
const { billingEnabled } = require("./billing");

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
const PROP_ALLOWLIST = new Set(["terms_version", "source", "saved", "plan", "interval"]);

const FORBIDDEN_PROP_KEYS = new Set([
  "email", "name", "ip", "address", "phone", "firstname", "first_name", "lastname", "last_name",
  "full_name", "display_name", "license", "license_number", "license_no", "street", "city",
  "zip", "zipcode", "zip_code", "postal", "postal_code", "property_address", "buyer_email",
  "seller_email", "realtor_email", "user_agent", "ua", "ip_address", "client_ip",
  "x_forwarded_for", "authorization", "token", "password", "ssn", "dob", "date_of_birth",
  "photo", "face", "signature", "metadata", "hostname", "lat", "lon", "latitude", "longitude",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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

function sanitizeValue(v) {
  if (v == null) return undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const s = v.slice(0, 64);
    if (!s) return undefined;
    if (EMAIL_RE.test(s) || IPV4_RE.test(s)) return undefined;
    return s;
  }
  return undefined;
}

function sanitizeProps(props) {
  const out = {};
  if (!props || typeof props !== "object" || Array.isArray(props)) return out;
  for (const [key, value] of Object.entries(props)) {
    if (!PROP_ALLOWLIST.has(key) || looksLikePiiKey(key)) continue;
    const clean = sanitizeValue(value);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

function sanitizeUserId(userId) {
  if (typeof userId !== "string") return null;
  const id = userId.trim();
  if (!id || EMAIL_RE.test(id) || IPV4_RE.test(id) || id.includes(" ")) return null;
  // Column is uuid; drop anything that is not a UUID (including emails).
  return UUID_RE.test(id) ? id : null;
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
    user_id: sanitizeUserId(userId),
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

function track(eventType, payload = {}) {
  const p = Promise.resolve()
    .then(() => writeEvent(eventType, payload))
    .catch(() => {
      safeLog("error", "event track failed", { eventType: EVENT_TYPES.has(eventType) ? eventType : "unknown" });
    });
  pending.add(p);
  p.finally(() => pending.delete(p));
  return p;
}

async function flushEvents() {
  await Promise.allSettled([...pending]);
}

module.exports = {
  track,
  flushEvents,
  sanitizeProps,
  sanitizeUserId,
  EVENT_TYPES,
  BILLING_EVENT_TYPES,
  PROP_ALLOWLIST,
  FORBIDDEN_PROP_KEYS,
};
