// Allowlist serializers: the ONLY way a DB row may leave the server.
// Rule: never `select=*` and never spread a row. Unknown fields are dropped by construction.
// Aligns with InspectLegal Document 1 (Report Anonymization Standard, v0.1 draft) and Document 4
// (no inspector-level scores/grades/rankings until counsel conditions are met).
// Founder rule: inspector names stay hidden from everyone.

const { stripEmailDrafts } = require("./redact");
const pick = (obj, keys) =>
  Object.fromEntries(keys.filter((k) => obj && obj[k] !== undefined).map((k) => [k, obj[k]]));

// Document 1 §6: k = 10. Document 1 §4.2: city/ZIP3 only if the area has *more than* 20,000 residents
// (not >=). State (and metro/county when their own k is met) are the default public location.
const LOCATION_K_MIN = 10;
const LOCATION_POP_MIN = 20000; // threshold is exclusive: population must be > this

// TODO: wire a population dataset (Census Gazetteer or ACS) keyed by (city, state) and by ZIP3.
// lookupPopulation must return a number or null. null / missing => fail closed (no city, no ZIP3).
function lookupPopulation(_kind, _key) {
  return null;
}

// Policy coarsener for Public and Subscriber views (same location rules — Document 1 §5).
// Never emits ZIP5. City or ZIP3 only when groupSize >= k AND population > 20,000.
// If population data is unavailable, fail closed to state (and metro/county only if their k is met).
function coarsenLocation(input = {}, opts = {}) {
  const out = {};
  const state = input.state ? String(input.state).toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2) : "";
  if (state.length === 2) out.state = state;

  const k = Number(opts.groupSize);
  const metK = Number.isFinite(k) && k >= LOCATION_K_MIN;
  const popOf = (kind, key, explicit) => {
    if (explicit != null && explicit !== "") return Number(explicit);
    const fn = opts.lookupPopulation || lookupPopulation;
    const v = fn(kind, key, input);
    return v == null || v === "" ? null : Number(v);
  };

  // Metro/county are default-safe labels only when their group size meets k; otherwise drop to state.
  const metroK = opts.metroGroupSize != null ? Number(opts.metroGroupSize) : k;
  if (input.metro && Number.isFinite(metroK) && metroK >= LOCATION_K_MIN) out.metro = String(input.metro);
  const countyK = opts.countyGroupSize != null ? Number(opts.countyGroupSize) : k;
  if (input.county && Number.isFinite(countyK) && countyK >= LOCATION_K_MIN) out.county = String(input.county);

  if (metK && input.city) {
    const cityPop = popOf("city", input.city, opts.cityPopulation);
    if (cityPop != null && Number.isFinite(cityPop) && cityPop > LOCATION_POP_MIN) out.city = String(input.city);
  }
  if (metK && input.zip3) {
    const zip3 = String(input.zip3).replace(/\D/g, "").slice(0, 3);
    const zPop = popOf("zip3", zip3, opts.zip3Population);
    if (zip3.length === 3 && zPop != null && Number.isFinite(zPop) && zPop > LOCATION_POP_MIN) out.zip3 = zip3;
  }
  return out;
}

function decadeLabel(year) {
  const n = Number(year);
  if (!Number.isFinite(n) || n < 1000) return undefined;
  return `${Math.floor(n / 10) * 10}s`;
}

// Subscriber de-identified record (Document 1 §5). Public View has no per-report pages at launch —
// callers must not use this serializer for unauthenticated responses.
const SUBSCRIBER_REPORT_FIELDS = [
  "public_id", "state", "metro", "county", "city", "zip3", "inspection_year",
  "year_built_decade", "property_type", "sqft_band",
  "summary", "findings", "completeness_flags", "published_at", "methodology_version",
];
// Legal ruling: fraud_risk, inspector_grade and any fraud-related field, inspector-level score,
// grade or ranking are STAFF ONLY. They are never part of a subscriber, public, teaser or export view.
// Legal ruling (late Nov, reaffirmed by InspectLegal Dec 14): the per-report 0-100 sub-scores (trust, balance,
// completeness, technical, objectivity) are STAFF ONLY too, in snake_case and camelCase, including when nested
// inside analysis_data / analysis.
const STAFF_ONLY_SCORE_FIELDS = [
  "trust_score", "balance_score", "completeness_score", "technical_score", "objectivity_score",
  "trustScore", "balanceScore", "completenessScore", "technicalScore", "objectivityScore",
  "overall_score", "overallScore", "score", "scores", "sub_scores", "subScores", "subscores",
];
// Any key that names a score (e.g. avg_trust_score, reportScore) is staff-only, so unknown score fields fail closed.
const SCORE_KEY_RX = /score/i;
// Unicode-aware key match: NFKC-normalize (fullwidth / compatibility forms) and case-fold before comparing.
const foldKey = (k) => String(k).normalize("NFKC").toLowerCase();
const FOLDED_SCORE_FIELDS = new Set(STAFF_ONLY_SCORE_FIELDS.map(foldKey));
const isScoreKey = (k) => { const f = foldKey(k); return FOLDED_SCORE_FIELDS.has(f) || SCORE_KEY_RX.test(f); };
const MAX_STRIP_DEPTH = 20;
// Deep, in-place removal of every score key at any depth (objects and arrays). Returns the same value.
// Past MAX_STRIP_DEPTH the remaining subtree is dropped (emptied), never passed through unexamined.
function stripScoreFields(value, depth = 0) {
  if (!value || typeof value !== "object") return value;
  if (depth > MAX_STRIP_DEPTH) {
    if (Array.isArray(value)) value.length = 0;
    else for (const k of Object.keys(value)) delete value[k];
    return value;
  }
  if (Array.isArray(value)) { for (const v of value) stripScoreFields(v, depth + 1); return value; }
  for (const k of Object.keys(value)) {
    if (isScoreKey(k)) delete value[k];
    else stripScoreFields(value[k], depth + 1);
  }
  return value;
}
// M1 (QA): 0-100 sub-scores and letter grades are staff-only, including when the model writes them into free
// text. Non-staff text drops clauses that state a numeric score ("trust score 82", "scored 71/100", "85 out of
// 100") or a letter grade ("grade B", "graded C", "B grade"). Patterns are matched on an NFKC-normalized,
// case-folded copy with zero-width characters removed, so fullwidth or split spellings are caught too.
const SCORE_WORDS = "(?:trust|balance|completeness|technical|objectivity|overall|inspection|report|inspector)?\\s*[\\s_-]*scores?d?";
const SCORE_TEXT_PATTERNS = [
  // "trust score: 82", "scored 71", "score of 64/100"
  new RegExp("\\b(?:" + SCORE_WORDS + "|scored|scoring|scores)\\b[\\s:=#-]*(?:of|is|was|at)?[\\s:=#-]*\\d{1,3}(?:[.,]\\d+)?(?:\\s*(?:/|out of)\\s*100)?\\b", "i"),
  // "82/100", "82 out of 100"
  /\b\d{1,3}(?:[.,]\d+)?\s*(?:\/|out of)\s*100\b/i,
  // "grade B", "graded: C", "letter grade of A-"
  /\b(?:inspector\s+)?(?:letter\s+)?grad(?:e|ed)\b[\s:=#-]*(?:of|is|was|an?|the)?[\s:=#-]*[abcdf][+-]?(?![\w])/i,
  // "B grade", "C-rated" is not a grade; require the word grade/letter grade
  /(?<![\w])[abcdf][+-]?[\s-]+(?:letter\s+)?grade\b/i,
];
const foldText = (t) => String(t).normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "");
const hasScoreText = (t) => { const f = foldText(t); return SCORE_TEXT_PATTERNS.some((rx) => rx.test(f)); };
// Drop every sentence/clause that states a score or grade. Returns the cleaned text (may be empty).
function scrubScoreText(text) {
  if (typeof text !== "string" || !text) return text;
  const s = foldText(text);
  if (!hasScoreText(s)) return text;
  // Split into clauses, keeping separators so untouched prose reads naturally.
  const parts = s.split(/((?<=[.!?;])\s+|\n+|,\s+)/);
  let out = "";
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i];
    const sep = parts[i + 1] || "";
    if (hasScoreText(clause)) continue;
    out += clause + sep;
  }
  return out.replace(/^[\s,;]+|[\s,;]+$/g, "").replace(/\s{2,}/g, " ").trim();
}

const STAFF_ONLY_KEYS = [
  "fraud_risk", "inspector_grade", "fraudRisk", "inspectorGrade", "redFlags",
  "avg_grade", "ranking", "percentile",
  ...STAFF_ONLY_SCORE_FIELDS,
];
// InspectLegal ruling (Document 4): fraud_risk and inspector_grade are STAFF ONLY. They are never in any
// non-staff serializer (subscriber views, get_reports, share open, teaser, exports).
const STAFF_ONLY_REPORT_FIELDS = ["inspector_grade", "fraud_risk",
  "trust_score", "balance_score", "completeness_score", "technical_score", "objectivity_score"];
const STAFF_REPORT_FIELDS = [...SUBSCRIBER_REPORT_FIELDS, ...STAFF_ONLY_REPORT_FIELDS];
// inspector_public_id and exact year_built are intentionally absent (identity + quasi-identifier).

const PUBLIC_REPORT_FIELDS = SUBSCRIBER_REPORT_FIELDS; // location rules are the same; public still must not list rows

const ANALYSIS_FIELDS = [
  "homeAgeContext", "summary", "dealBreakers",
  "notableIssues", "minorObservations", "strengths", "concerns", "biasIndicators",
  "recommendation",
]; // emailBuyer/emailSeller/emailRealtor deliberately excluded.
// Staff-only analysis keys (Document 4): grade, fraud risk and fraud "red flags".
const STAFF_ONLY_ANALYSIS_FIELDS = ["inspectorGrade", "fraudRisk", "redFlags",
  "trustScore", "balanceScore", "completenessScore", "technicalScore", "objectivityScore"];
const STAFF_ANALYSIS_FIELDS = [...ANALYSIS_FIELDS, ...STAFF_ONLY_ANALYSIS_FIELDS];

const FINDING_FIELDS = ["item", "severity", "recommendation", "isCosmeticOverreach", "ageAppropriate"];
// Nested-key allowlist WITH types: findings are flat objects of short strings / booleans. Anything else
// (nested objects, arrays, extra keys, non-object items) is dropped, so model output can't smuggle fields.
const SEVERITIES = new Set(["critical", "major", "moderate", "minor"]);
const MAX_FINDINGS = 100;
const shortText = (v, max = 500) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : undefined);
function sanitizeFinding(f) {
  if (!f || typeof f !== "object" || Array.isArray(f)) return null;
  const out = {};
  const item = shortText(f.item, 300);
  if (!item) return null;
  out.item = item;
  const sev = typeof f.severity === "string" ? f.severity.trim().toLowerCase() : "";
  if (SEVERITIES.has(sev)) out.severity = sev;
  const rec = shortText(f.recommendation, 500);
  if (rec) out.recommendation = rec;
  for (const b of ["isCosmeticOverreach", "ageAppropriate"]) if (typeof f[b] === "boolean") out[b] = f[b];
  return out;
}
const sanitizeFindings = (list) => (Array.isArray(list) ? list.slice(0, MAX_FINDINGS).map(sanitizeFinding).filter(Boolean) : undefined);
const sanitizeStrings = (list, max = 300) => (Array.isArray(list) ? list.slice(0, MAX_FINDINGS).filter((x) => typeof x === "string").map((x) => x.slice(0, max)) : undefined);
const SCORE_KEYS = ["trustScore", "balanceScore", "completenessScore", "technicalScore", "objectivityScore"];
const STRING_LIST_KEYS = ["strengths", "concerns", "biasIndicators", "redFlags"];
const TEXT_KEYS = ["homeAgeContext", "summary", "recommendation", "inspectorGrade", "fraudRisk", "emailBuyer", "emailSeller", "emailRealtor"];

// Neutral report completeness flags (Document 4 §4.2): counts per finding category only. No letter grade,
// no ranking, no "High"/"Low" label. Only emitted on records whose group meets k (see kMet).
function completenessFlags(analysis) {
  const a = analysis || {};
  const n = (k) => (Array.isArray(a[k]) ? a[k].length : 0);
  return { deal_breakers: n("dealBreakers"), notable_issues: n("notableIssues"), minor_observations: n("minorObservations") };
}
const kMet = (opts) => !!opts && Number.isFinite(Number(opts.groupSize)) && Number(opts.groupSize) >= LOCATION_K_MIN;
// If a caller passes a group size, it is enforced: records in groups smaller than k are suppressed (null).
const kSuppressed = (opts) => !!opts && opts.groupSize !== undefined && !kMet(opts);

function toPublicReport(row, opts) {
  // Subscriber allowlist. Do not ship this to logged-out clients (no per-report public pages).
  if (!row || kSuppressed(opts)) return null;
  const out = pick(row, opts && opts.staff ? STAFF_REPORT_FIELDS : SUBSCRIBER_REPORT_FIELDS);
  if (!kMet(opts)) delete out.completeness_flags;
  if (out.findings !== undefined) out.findings = sanitizeFindings(out.findings) || [];
  return out;
}

function toPublicAnalysis(a, opts = {}) {
  const src = a && typeof a === "object" && !Array.isArray(a) ? a : {};
  const out = pick(src, opts.staff ? STAFF_ANALYSIS_FIELDS : ANALYSIS_FIELDS);
  for (const k of Object.keys(out)) {
    if (k === "dealBreakers" || k === "notableIssues" || k === "minorObservations") out[k] = sanitizeFindings(out[k]) || [];
    else if (STRING_LIST_KEYS.includes(k)) out[k] = sanitizeStrings(out[k]) || [];
    else if (SCORE_KEYS.includes(k)) { const n = Number(out[k]); if (Number.isFinite(n) && out[k] !== "" && out[k] !== null) out[k] = Math.max(0, Math.min(100, Math.round(n))); else delete out[k]; }
    else if (TEXT_KEYS.includes(k)) { const t = shortText(out[k], 2000); if (t === undefined) delete out[k]; else out[k] = t; }
  }
  // Owner / share / subscriber views: never include party-email draft fields, and strip draft-shaped
  // copy that the model sometimes writes into recommendation / summary / lists.
  if (!opts.staff) {
    for (const k of ["emailBuyer", "emailSeller", "emailRealtor"]) delete out[k];
    for (const k of TEXT_KEYS) if (typeof out[k] === "string") out[k] = stripEmailDrafts(out[k]);
    // M1: score / grade statements in free text are staff-only too.
    for (const k of TEXT_KEYS) if (typeof out[k] === "string") out[k] = scrubScoreText(out[k]);
    for (const k of STRING_LIST_KEYS) if (Array.isArray(out[k])) out[k] = out[k].map((x) => (typeof x === "string" ? scrubScoreText(x) : x)).filter((x) => x !== "");
    for (const k of STRING_LIST_KEYS) if (Array.isArray(out[k])) out[k] = out[k].map((x) => (typeof x === "string" ? stripEmailDrafts(x) : x));
    for (const listK of ["dealBreakers", "notableIssues", "minorObservations"]) {
      if (!Array.isArray(out[listK])) continue;
      for (const f of out[listK]) if (f && typeof f.recommendation === "string") f.recommendation = stripEmailDrafts(f.recommendation);
      for (const f of out[listK]) if (f && typeof f === "object") for (const fk of ["item", "recommendation"]) if (typeof f[fk] === "string") f[fk] = scrubScoreText(f[fk]);
    }
  }
  // Defense in depth: no score key survives at any depth for non-staff (fail closed).
  if (!opts.staff) stripScoreFields(out);
  return out;
}

// Inspector directory / per-inspector aggregates are not published (Document 1 §5 identity: none;
// Document 4: NO-GO for inspector-level scores, grades, rankings, or labels). Always returns null.
const PUBLIC_INSPECTOR_FIELDS = [];
const toPublicInspector = (_row) => null;

// Teaser (logged-out marketing preview). Legal: teaser data must be FICTIONAL, with no fraud field, no grade
// and no "High" label. The frontend should use FICTIONAL_TEASER_RECORDS; toTeaser() exists only for a future
// aggregate teaser and emits neutral, k-gated fields (null when the group is smaller than k).
const TEASER_FIELDS = ["state", "metro", "county", "city", "zip3", "inspection_year", "completeness_flags"];
function toTeaser(row, opts) {
  if (!row || !kMet(opts)) return null;
  const view = toLegacyReportView(row, opts);
  return view ? pick(view, TEASER_FIELDS) : null;
}
const FICTIONAL_TEASER_RECORDS = Object.freeze([
  { fictional: true, state: "TX", inspection_year: 2026, year_built_decade: "1990s", property_type: "Single family", completeness_flags: { deal_breakers: 1, notable_issues: 4, minor_observations: 9 } },
  { fictional: true, state: "TX", inspection_year: 2026, year_built_decade: "2010s", property_type: "Townhome", completeness_flags: { deal_breakers: 0, notable_issues: 2, minor_observations: 6 } },
  { fictional: true, state: "TX", inspection_year: 2025, year_built_decade: "1970s", property_type: "Single family", completeness_flags: { deal_breakers: 2, notable_issues: 5, minor_observations: 12 } },
]);

// Parse a legacy property_address into candidate tokens. Never returns the street.
// ZIP5 may be present on the input; only ZIP3 is extracted, and coarsenLocation decides whether to emit it.
function parseCoarseLocation(address) {
  const s = String(address || "").trim();
  if (!s) return {};
  let m = s.match(/,\s*([^,]+),\s*([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?\s*$/);
  if (m) {
    const out = { state: m[2].toUpperCase(), zip3: m[3].slice(0, 3) };
    const city = m[1].trim();
    if (city && !/^\d/.test(city) && !/\b(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Ct|Court)\b/i.test(city)) {
      out.city = city;
    }
    return out;
  }
  m = s.match(/\b([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?\s*$/);
  if (m) return { state: m[1].toUpperCase(), zip3: m[2].slice(0, 3) };
  return {};
}

// analysis_data is no longer forbidden as a key: toLegacyReportView emits it ONLY as the allowlisted
// toPublicAnalysis output (same object as `analysis`). Tests assert it carries no staff-only, email-draft,
// PII, or pii_enc keys. Exact year_built stays forbidden (only the decade is shown).
const LEGACY_REPORT_FORBIDDEN_KEYS = [
  "id", "buyer_email", "seller_email", "realtor_email", "property_address",
  "inspector_name", "company_name", "license_no", "report_text_excerpt",
  "report_photos", "submitted_by", "emailBuyer", "emailSeller",
  "emailRealtor", "street", "address", "zip5", "zip", "inspector_public_id",
  "year_built", "pii_enc", "analysis_enc", "analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at", "analysis_data_enc", "report_text_excerpt_enc", "recipient_email_enc", "recipient_email_hash",
  ...STAFF_ONLY_KEYS,
];

const INSPECTOR_FORBIDDEN_KEYS = [
  "id", "name", "company_name", "license_no", "city", "email", "phone", "bio",
  "stripe_session_id", "conflict_flag", "registered_at", "subscription_expires_at",
  "public_id", "avg_trust_score", "avg_balance_score", "avg_completeness_score",
  "avg_objectivity_score", "avg_grade", "report_count", "display_name",
];

function toLegacyReportView(row, opts = {}) {
  if (!row) return null;
  const parsed = parseCoarseLocation(row.property_address || row.address);
  const loc = coarsenLocation({
    state: row.state || parsed.state,
    metro: row.metro,
    county: row.county,
    city: row.city || parsed.city,
    zip3: row.zip3 || parsed.zip3,
  }, opts);
  const analysis = toPublicAnalysis(row.analysis_data || row.analysis || {}, { staff: !!opts.staff });
  const findings = [];
  for (const k of ["dealBreakers", "notableIssues", "minorObservations"]) {
    if (Array.isArray(analysis[k])) findings.push(...analysis[k]); // already sanitized by toPublicAnalysis
  }
  const yearRaw = row.inspection_year || row.report_year || (row.inspection_date && String(row.inspection_date).slice(0, 4));
  const mapped = {
    public_id: row.public_id,
    ...loc,
    inspection_year: yearRaw ? Number(String(yearRaw).slice(0, 4)) : undefined,
    year_built_decade: row.year_built_decade || decadeLabel(row.year_built),
    property_type: row.property_type,
    sqft_band: row.sqft_band,
    trust_score: row.trust_score,
    balance_score: row.balance_score,
    completeness_score: row.completeness_score,
    technical_score: row.technical_score,
    objectivity_score: row.objectivity_score,
    ...(opts.staff ? { inspector_grade: row.inspector_grade, fraud_risk: row.fraud_risk } : {}),
    summary: analysis.summary || row.summary,
    findings: findings.length ? findings : undefined,
    completeness_flags: kMet(opts) && Object.keys(analysis).length ? completenessFlags(analysis) : undefined,
    published_at: row.published_at || row.completed_at,
    methodology_version: row.methodology_version,
  };
  // toLegacyReportView is a field mapper; k suppression of whole records is the caller's job (server/privacy/kgate.js).
  const out = toPublicReport(mapped, { ...opts, groupSize: undefined, ...(kMet(opts) ? { groupSize: opts.groupSize } : {}) }) || {};
  if (analysis && Object.keys(analysis).length) {
    out.analysis = analysis;
    // The live frontend reads r.analysis_data: emit the SAME allowlisted analysis (staff-only and email keys
    // already stripped by toPublicAnalysis), never the raw row.analysis_data or pii_enc.
    out.analysis_data = analysis;
  }
  // Real created_at only. Do not fall back to inspection_date (redacted) or published_at.
  if (row.created_at) out.created_at = row.created_at;
  return out;
}

// Public View (logged-out): no per-report pages at launch (Document 1 §5). Always [].
const toPublicReportList = (_rows) => [];

module.exports = {
  toPublicReport, toPublicAnalysis, toPublicInspector, toTeaser,
  toLegacyReportView, toPublicReportList,
  coarsenLocation, parseCoarseLocation, lookupPopulation, decadeLabel,
  completenessFlags, kMet, FICTIONAL_TEASER_RECORDS,
  STAFF_ONLY_REPORT_FIELDS, STAFF_REPORT_FIELDS, STAFF_ONLY_ANALYSIS_FIELDS, STAFF_ANALYSIS_FIELDS,
  LOCATION_K_MIN, LOCATION_POP_MIN,
  LEGACY_REPORT_FORBIDDEN_KEYS, INSPECTOR_FORBIDDEN_KEYS,
  TEASER_FIELDS, PUBLIC_REPORT_FIELDS, SUBSCRIBER_REPORT_FIELDS,
  PUBLIC_INSPECTOR_FIELDS, ANALYSIS_FIELDS, STAFF_ONLY_KEYS, FINDING_FIELDS, sanitizeFinding,
  STAFF_ONLY_SCORE_FIELDS, isScoreKey, stripScoreFields, scrubScoreText,
};
// Back-compat alias used by older tests / comments
module.exports.coarseLocation = parseCoarseLocation;
