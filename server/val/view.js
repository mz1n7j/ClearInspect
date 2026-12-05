// VAL View serializer + eligibility filter. NEW allowlist: never reuses toReportView / toUserReport /
// toPublicAnalysis (those carry scores). Output per report: { id: rpt_, inspectionYear, findings[], photos[] }.
const { redactDeep, scanDeep, containsKnown, stripEmailDrafts } = require("../privacy/redact");
const { knownIdentity, decryptRowIdentity } = require("../privacy/views");

const CONSENT_SOURCES = new Set(["upload_checkbox", "uploader_opt_in", "exhibit_b_v2"]);
const MAX_REPORTS = 20;
const MAX_FINDINGS = 60;
const MAX_DESC = 400;

// Columns the VAL reader may select. Note: no scores, grades, fraud fields, excerpt or plaintext legacy columns.
const REPORT_COLS = "id,public_id,report_year,address_hash,address_match_status,val_sharing_consent,val_sharing_consent_source," +
  "val_sharing_withdrawn_at,val_display_hold,review_status,status,archived_at,analysis_data,pii_enc";

// Server-side eligibility (spec §5). `withheld` = an active owner withhold exists for this address.
function isEligible(row, { addressHash, withheld = false }) {
  if (!row || withheld) return false;
  if (!addressHash || row.address_hash !== addressHash) return false;
  if (row.address_match_status !== "confident") return false;
  if (row.val_sharing_consent !== true || row.val_sharing_withdrawn_at) return false;
  if (!CONSENT_SOURCES.has(row.val_sharing_consent_source)) return false;
  if (row.val_display_hold === true) return false;
  if (row.review_status !== "approved") return false;
  if (row.archived_at || row.status === "archived" || row.status === "failed") return false;
  if (typeof row.public_id !== "string" || !/^rpt_[A-Za-z0-9_-]{22}$/.test(row.public_id)) return false;
  return true;
}

const COMPONENTS = [
  ["Roof", /\broof|shingle|flashing|gutter/i], ["Electrical", /electric|breaker|panel|wiring|outlet|gfci|afci/i],
  ["Plumbing", /plumb|pipe|leak|water heater|drain|faucet|toilet|sewer/i], ["HVAC", /hvac|furnace|a\/c|air condition|heat pump|duct|condenser/i],
  ["Foundation / Structure", /foundation|slab|structur|beam|joist|settle/i], ["Exterior", /siding|exterior|fence|deck|porch|grading|drainage/i],
  ["Windows / Doors", /window|door/i], ["Attic / Insulation", /attic|insulation|ventilat/i], ["Appliances", /appliance|dishwasher|oven|range|disposal/i],
  ["Interior", /wall|ceiling|floor|stair|interior/i],
];
const componentOf = (t) => (COMPONENTS.find(([, rx]) => rx.test(t)) || ["General"])[0];
const SECTIONS = [["dealBreakers", "significant_defect"], ["notableIssues", "notable_issue"], ["minorObservations", "minor_observation"]];
const SEV = new Set(["critical", "major", "moderate", "minor"]);

function cleanText(s, known) {
  let t = stripEmailDrafts(String(s || "")).replace(/\s+/g, " ").trim().slice(0, MAX_DESC);
  t = redactDeep(t, known);
  // Drop narrative that still trips the scanner or still contains a known identity value (fail closed).
  if (!t || scanDeep(t).length || containsKnown(t, known)) return null;
  return t;
}

// Known identity for scrubbing: vault identity (inspector, company, license, address, party emails and
// email-local-part names) plus any extra canaries the caller passes.
function knownFor(row) {
  const pii = decryptRowIdentity(row);
  const parts = [pii.buyerEmail, pii.sellerEmail, pii.realtorEmail].filter(Boolean)
    .flatMap((e) => String(e).split("@")[0].split(/[._+-]/)).filter((p) => p.length >= 4);
  return knownIdentity(row).concat(parts);
}

function toValReport(row, { photos = [] } = {}) {
  const known = knownFor(row);
  const a = row.analysis_data && typeof row.analysis_data === "object" ? row.analysis_data : {};
  const findings = [];
  for (const [key, category] of SECTIONS) {
    for (const f of Array.isArray(a[key]) ? a[key] : []) {
      if (!f || typeof f !== "object" || findings.length >= MAX_FINDINGS) continue;
      const item = cleanText(f.item, known);
      if (!item) continue;
      const rec = f.recommendation ? cleanText(f.recommendation, known) : null;
      findings.push({
        component: componentOf(String(f.item || "")),
        category,
        severity: SEV.has(f.severity) ? f.severity : category === "minor_observation" ? "minor" : "moderate",
        description: rec ? `${item} Recommendation: ${rec}` : item,
      });
    }
  }
  const year = Number(row.report_year);
  return {
    id: row.public_id,
    inspectionYear: Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : null,
    findings,
    photos: photos.map((p) => ({ id: p.public_id, width: p.width | 0, height: p.height | 0, caption: p.caption ? cleanText(p.caption, known) : null })),
  };
}

const ALLOWED_REPORT_KEYS = new Set(["id", "inspectionYear", "findings", "photos"]);
const ALLOWED_FINDING_KEYS = new Set(["component", "category", "severity", "description"]);
const ALLOWED_PHOTO_KEYS = new Set(["id", "width", "height", "caption"]);
const FORBIDDEN_RX = /score|grade|rank|percentile|bias|fraud|risk|redflag|inspector|company|license|email|phone|name|address_hash|pii|enc|excerpt|original|path|url|submitted_by/i;

// Final structural check over the whole payload: only allowlisted keys, prefixed ids, and no PII scanner hits
// inside reports. Throws (fail closed) on any violation.
function assertValPayload(payload) {
  const bad = (why) => { const e = new Error(`VAL_PAYLOAD_BLOCKED:${why}`); e.code = "VAL_PAYLOAD_BLOCKED"; throw e; };
  for (const r of payload.reports || []) {
    for (const k of Object.keys(r)) if (!ALLOWED_REPORT_KEYS.has(k) || FORBIDDEN_RX.test(k)) bad("report_key");
    if (!/^rpt_/.test(r.id)) bad("report_id");
    for (const f of r.findings) for (const k of Object.keys(f)) if (!ALLOWED_FINDING_KEYS.has(k)) bad("finding_key");
    for (const p of r.photos) { for (const k of Object.keys(p)) if (!ALLOWED_PHOTO_KEYS.has(k)) bad("photo_key"); if (!/^img_/.test(p.id)) bad("photo_id"); }
    if (scanDeep(r).length) bad("pii_scan");
  }
  const wm = payload.watermark || {};
  if (!/^acct_/.test(wm.accountRef || "")) bad("watermark");
}

module.exports = { isEligible, toValReport, assertValPayload, knownFor, REPORT_COLS, CONSENT_SOURCES, MAX_REPORTS };
