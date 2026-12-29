const { noStore } = require("./http");
// Server-side authn/authz + response allowlists for the P0 hotfix.
// Works against the EXISTING schema only: auth users (Supabase GoTrue) + profiles.role.
// The client's role claim (localStorage) is never trusted; role always comes from profiles.

// Strict Bearer parse: "Bearer", "Bearer ", "Bearer  " and non-Bearer schemes all yield "".
function getBearer(req) {
  const h = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || "");
  const m = h.match(/^Bearer\s+(\S+)\s*$/i);
  return m ? m[1] : "";
}

// Verify the access token with Supabase Auth. Returns the auth user ({ id, email, ... }) or null.
async function verifyUser(SB, SK, token) {
  if (!SB || !SK || !token) return null;
  try {
    const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SK, Authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    const u = await r.json();
    return u && typeof u.id === "string" && u.id ? u : null;
  } catch (_) { return null; }
}

// Sends 401 JSON and returns null when the caller has no valid session.
async function requireUser(req, res, { SB, SK }) {
  noStore(res);
  const token = getBearer(req);
  if (!token) { res.status(401).json({ error: "Login required.", code: "AUTH_REQUIRED" }); return null; }
  const user = await verifyUser(SB, SK, token);
  if (!user) { res.status(401).json({ error: "Session expired. Please sign back in.", code: "SESSION_EXPIRED" }); return null; }
  return user;
}

// Role from the profiles table (service key). null on any failure (fail closed).
async function getRole(SB, SK, userId) {
  if (!SB || !SK || !userId) return null;
  try {
    const r = await fetch(`${SB}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=role`, {
      headers: { apikey: SK, Authorization: `Bearer ${SK}` },
    });
    if (!r.ok) return null;
    const rows = await r.json();
    return Array.isArray(rows) && rows[0] && typeof rows[0].role === "string" ? rows[0].role : null;
  } catch (_) { return null; }
}

const isAdminRole = (role) => role === "admin";
const isStaffRole = (role) => role === "admin" || role === "dispute_analyst";

// Share / invite / template email-matching requires a confirmed auth email (H2).
function isEmailConfirmed(user) {
  return !!(user && user.email_confirmed_at);
}
function requireConfirmedEmail(user, res) {
  if (isEmailConfirmed(user)) return true;
  if (res && typeof res.status === "function") res.status(403).json({ error: "EMAIL_UNCONFIRMED", code: "EMAIL_UNCONFIRMED" });
  return false;
}

// Roles a user may pick at public signup. admin / dispute_analyst are never self-assignable.
const SELF_SIGNUP_ROLES = ["buyer", "seller", "realtor", "inspector"];
const safeSignupRole = (role) => (SELF_SIGNUP_ROLES.includes(role) ? role : "buyer");

// ── Non-staff report view ───────────────────────────────────────────────
// Legal ruling: fraud_risk, inspector_grade and any fraud-related field, inspector-level
// score, grade or ranking are STAFF ONLY. Also never: inspector identity, addresses,
// party emails, license numbers, raw text, photos.
// Per-report 0-100 sub-scores are staff-only too (legal ruling): snake_case and camelCase.
const { STAFF_ONLY_SCORE_FIELDS, stripScoreFields } = require("./privacy/allowlist");
const STAFF_ONLY_ANALYSIS_KEYS = ["fraudRisk", "inspectorGrade", "redFlags", "grade", "fraud", "ranking", "percentile",
  ...STAFF_ONLY_SCORE_FIELDS];

const USER_ANALYSIS_FIELDS = [
  "homeAgeContext", "summary", "dealBreakers", "notableIssues", "minorObservations",
  "strengths", "concerns", "biasIndicators", "recommendation",
];

// Column names kept as the live frontend expects them (raw DB names).
const USER_REPORT_FIELDS = [
  "id", "submitted_by", "status", "created_at", "completed_at", "report_year",
  "impacted_sale", "property_type",
];

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

function toUserAnalysis(a) {
  return pick(a && typeof a === "object" ? a : {}, USER_ANALYSIS_FIELDS);
}

// Two-letter state only, parsed from the end of a legacy property_address. Never street/city/ZIP.
function stateFromAddress(addr) {
  const m = String(addr || "").match(/(?:^|[,\s])([A-Za-z]{2})\s*(?:\d{5}(?:-\d{4})?)?\s*$/);
  return m ? m[1].toUpperCase() : undefined;
}

function toUserReport(row) {
  if (!row) return null;
  const out = pick(row, USER_REPORT_FIELDS);
  const st = row.state || stateFromAddress(row.property_address);
  if (st) out.state = st;
  out.analysis_data = toUserAnalysis(row.analysis_data);
  return stripScoreFields(out);
}

// Removes staff-only keys but keeps the rest of the object (used for the analyze response the
// uploader's UI renders right after upload, and for party emails).
function stripStaffOnly(analysis) {
  const out = { ...(analysis || {}) };
  for (const k of STAFF_ONLY_ANALYSIS_KEYS) delete out[k];
  return stripScoreFields(out);
}

// Fields the live App.jsx / DisputeComponents actually read off the sign-in profile.
// Everything else on the profiles row (stripe_customer_id, login/session counters, last_seen, …) stays server-side.
const PUBLIC_PROFILE_FIELDS = [
  "id", "email", "name", "license_number",
  "subscription_status", "trial_started_at", "inspection_count",
  "terms_accepted_at", "terms_version",
];
function toPublicProfile(row) {
  if (!row || typeof row !== "object") return null;
  return pick(row, PUBLIC_PROFILE_FIELDS);
}

const FORBIDDEN_USER_REPORT_KEYS = [
  "inspector_name", "company_name", "license_no", "property_address", "buyer_email",
  "seller_email", "realtor_email", "report_text_excerpt", "report_photos",
  "fraud_risk", "inspector_grade", "inspection_date", "pii_enc", "analysis_enc", "analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at", "analysis_data_enc", "report_text_excerpt_enc", "recipient_email_enc", "recipient_email_hash",
  ...STAFF_ONLY_SCORE_FIELDS,
];

const escHtml = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

module.exports = {
  getBearer, verifyUser, requireUser, getRole, isAdminRole, isStaffRole, isEmailConfirmed, requireConfirmedEmail,
  SELF_SIGNUP_ROLES, safeSignupRole,
  toUserReport, toUserAnalysis, stripStaffOnly, stateFromAddress, escHtml,
  USER_REPORT_FIELDS, USER_ANALYSIS_FIELDS, STAFF_ONLY_ANALYSIS_KEYS, FORBIDDEN_USER_REPORT_KEYS,
  PUBLIC_PROFILE_FIELDS, toPublicProfile,
};
