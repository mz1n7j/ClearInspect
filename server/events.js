// Privacy-safe KPI event tracker.
// Fire-and-forget: callers must not await, and a failure must never fail the request.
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
  userRef,
  EVENT_TYPES,
  BILLING_EVENT_TYPES,
  PROP_ALLOWLIST,
  FORBIDDEN_PROP_KEYS,
};
