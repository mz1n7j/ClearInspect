// Allowlist serializers: the ONLY way a DB row may leave the server.
// Rule: never `select=*` and never spread a row. Unknown fields are dropped by construction.
// Usage: res.json({ report: toPublicReport(row) })

const pick = (obj, keys) =>
  Object.fromEntries(keys.filter((k) => obj && obj[k] !== undefined).map((k) => [k, obj[k]]));

// Fields on published_reports (already redacted at ingestion). Address is coarse only.
const PUBLIC_REPORT_FIELDS = [
  "public_id", "inspector_public_id", "state", "county", "city", "zip3", "inspection_year",
  "year_built", "property_type", "sqft_band", "trust_score", "balance_score",
  "completeness_score", "technical_score", "objectivity_score", "inspector_grade",
  "fraud_risk", "summary", "findings", "published_at", "methodology_version",
];

// Analysis blobs are rebuilt from a fixed shape; free-text is run through the scanner by the caller.
const ANALYSIS_FIELDS = [
  "trustScore", "fraudRisk", "balanceScore", "inspectorGrade", "completenessScore",
  "technicalScore", "objectivityScore", "homeAgeContext", "summary", "dealBreakers",
  "notableIssues", "minorObservations", "strengths", "concerns", "biasIndicators",
  "redFlags", "recommendation",
]; // NOTE: emailBuyer/emailSeller/emailRealtor deliberately excluded.

const FINDING_FIELDS = ["item", "severity", "recommendation", "isCosmeticOverreach", "ageAppropriate"];

function toPublicReport(row) {
  if (!row) return null;
  const out = pick(row, PUBLIC_REPORT_FIELDS);
  if (Array.isArray(out.findings)) out.findings = out.findings.map((f) => pick(f, FINDING_FIELDS));
  return out;
}

function toPublicAnalysis(a) {
  const out = pick(a || {}, ANALYSIS_FIELDS);
  for (const k of ["dealBreakers", "notableIssues", "minorObservations"]) {
    if (Array.isArray(out[k])) out[k] = out[k].map((f) => pick(f, FINDING_FIELDS));
  }
  return out;
}

// Inspectors (v2, owner directive): identity is PRIVATE. Public output is pseudonymous: no name, company, license number,
// city, contact info or bio. Only a stable pseudonymous ID, state, and aggregate scores. Unmasking = separate authorized,
// audited admin flow (never a public/unauthenticated route).
const PUBLIC_INSPECTOR_FIELDS = [
  "public_id", "state", "avg_trust_score", "avg_balance_score", "avg_completeness_score",
  "avg_objectivity_score", "avg_grade", "report_count",
];
const toPublicInspector = (row) => (row ? pick(row, PUBLIC_INSPECTOR_FIELDS) : null);

// Buyer-facing search result row (teaser; paid unlock returns toPublicReport).
const TEASER_FIELDS = ["public_id", "state", "county", "zip3", "inspection_year", "inspector_grade", "trust_score"];
const toTeaser = (row) => (row ? pick(row, TEASER_FIELDS) : null);


// Coarse geography from a legacy property_address. Never returns the street (the
// segment before the city/state/zip). If the parse is uncertain, only state/zip3
// are emitted when those tokens are found at the end; otherwise {}.
function coarseLocation(address) {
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

// Keys that must never appear on a serialized legacy report (used by tests and docs).
const LEGACY_REPORT_FORBIDDEN_KEYS = [
  "id", "buyer_email", "seller_email", "realtor_email", "property_address",
  "inspector_name", "company_name", "license_no", "report_text_excerpt",
  "report_photos", "submitted_by", "analysis_data", "emailBuyer", "emailSeller",
  "emailRealtor", "street", "address",
];

const INSPECTOR_FORBIDDEN_KEYS = [
  "id", "name", "company_name", "license_no", "city", "email", "phone", "bio",
  "stripe_session_id", "conflict_flag", "registered_at", "subscription_expires_at",
];

// Map a legacy inspection_reports row to the same allowlisted shape as toPublicReport,
// plus an `analysis` object filtered by toPublicAnalysis. Does not invent identity.
function toLegacyReportView(row) {
  if (!row) return null;
  const loc = coarseLocation(row.property_address || row.address);
  const analysis = toPublicAnalysis(row.analysis_data || row.analysis || {});
  const findings = [];
  for (const k of ["dealBreakers", "notableIssues", "minorObservations"]) {
    if (Array.isArray(analysis[k])) findings.push(...analysis[k].map((f) => pick(f, FINDING_FIELDS)));
  }
  const yearRaw = row.inspection_year || row.report_year || (row.inspection_date && String(row.inspection_date).slice(0, 4));
  const mapped = {
    public_id: row.public_id,
    inspector_public_id: row.inspector_public_id,
    state: row.state || loc.state,
    county: row.county,
    city: row.city || loc.city,
    zip3: row.zip3 || loc.zip3,
    inspection_year: yearRaw ? Number(yearRaw) : undefined,
    year_built: row.year_built,
    property_type: row.property_type,
    sqft_band: row.sqft_band,
    trust_score: row.trust_score,
    balance_score: row.balance_score,
    completeness_score: row.completeness_score,
    technical_score: row.technical_score,
    objectivity_score: row.objectivity_score,
    inspector_grade: row.inspector_grade,
    fraud_risk: row.fraud_risk,
    summary: analysis.summary || row.summary,
    findings: findings.length ? findings : undefined,
    published_at: row.published_at || row.completed_at,
    methodology_version: row.methodology_version,
  };
  const out = toPublicReport(mapped) || {};
  if (analysis && Object.keys(analysis).length) out.analysis = analysis;
  return out;
}

module.exports.toLegacyReportView = toLegacyReportView;
module.exports.coarseLocation = coarseLocation;
module.exports.LEGACY_REPORT_FORBIDDEN_KEYS = LEGACY_REPORT_FORBIDDEN_KEYS;
module.exports.INSPECTOR_FORBIDDEN_KEYS = INSPECTOR_FORBIDDEN_KEYS;
module.exports.TEASER_FIELDS = TEASER_FIELDS;

module.exports.toPublicReport = toPublicReport;
module.exports.toPublicAnalysis = toPublicAnalysis;
module.exports.toPublicInspector = toPublicInspector;
module.exports.toTeaser = toTeaser;
module.exports.PUBLIC_REPORT_FIELDS = PUBLIC_REPORT_FIELDS;
module.exports.PUBLIC_INSPECTOR_FIELDS = PUBLIC_INSPECTOR_FIELDS;
module.exports.ANALYSIS_FIELDS = ANALYSIS_FIELDS;
