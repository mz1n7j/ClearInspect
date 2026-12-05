// Route-level report views. Combines: allowlist serializer, staff-only fields (Document 4), k-gate
// (Document 1 §6), mandatory human review of model output (ops rule), redaction (defense in depth),
// and pseudonymous public_id. Every non-staff response about a report goes through toReportView.
const { toLegacyReportView, completenessFlags, toPublicAnalysis } = require("./allowlist");
const { gateRecord } = require("./kgate");
const { redactDeep } = require("./redact");

const LOCATION_KEYS = ["state", "metro", "county", "city", "zip3"];
// Fields derived from model output: hidden from non-staff until a staff reviewer approves the record.
const MODEL_OUTPUT_KEYS = ["summary", "findings", "analysis", "analysis_data", "completeness_flags", "trust_score", "balance_score",
  "completeness_score", "technical_score", "objectivity_score"];

function reportPublicId(row) {
  if (row && typeof row.public_id === "string" && /^rpt_/.test(row.public_id)) return row.public_id;
  if (!row || !row.id || !process.env.PUBLIC_ID_HMAC_KEY_B64) return undefined; // fail closed: omit
  try { return require("./crypto").publicId("rpt", row.id); } catch (_) { return undefined; }
}

// Legacy plaintext identity values on a row (server-side only) used to scrub model text before display.
function knownIdentity(row = {}, extra = {}) {
  const addr = String(row.property_address || extra.propertyAddress || "");
  const [street, city] = addr.split(",").map((x) => x.trim());
  return [row.inspector_name, row.company_name, row.license_no, street, city, row.buyer_email, row.seller_email, row.realtor_email,
    extra.inspectorName, extra.companyName, extra.licenseNo, extra.buyerEmail, extra.sellerEmail, extra.realtorEmail]
    .filter((v) => v && String(v).trim().length >= 3 && !/^unknown$/i.test(String(v).trim()));
}

const isApproved = (row) => !!row && row.review_status === "approved";

// ctx: { staff, isOwner, index (from kgate.buildGroupIndex/fetchGroupIndex), invited, lookupPopulation }
// Returns null when the viewer must not see the record at all.
function toReportView(row, ctx = {}) {
  if (!row) return null;
  const known = knownIdentity(row);
  const public_id = reportPublicId(row);

  if (ctx.staff) {
    const out = toLegacyReportView({ ...row, public_id }, { staff: true });
    out.review_status = row.review_status || "legacy_unreviewed";
    return redactDeep(out, known);
  }

  const approved = isApproved(row);
  const gate = ctx.index ? gateRecord(row, ctx.index, { lookupPopulation: ctx.lookupPopulation }) : null;
  // Others' records: only approved records in a group of k >= 10. Owner / invited recipient: always their record.
  if (!ctx.isOwner && !ctx.invited && (!approved || !gate)) return null;

  const out = toLegacyReportView({ ...row, public_id }, {});
  for (const k of LOCATION_KEYS) delete out[k];
  Object.assign(out, gate ? gate.location : pickState(row));
  if (gate && gate.generalized) { delete out.year_built_decade; delete out.property_type; }

  if (!approved) {
    for (const k of MODEL_OUTPUT_KEYS) delete out[k];
    delete out.published_at;
    out.review_status = "pending";
  } else {
    delete out.completeness_flags;
    if (gate) out.completeness_flags = completenessFlags(toPublicAnalysis(row.analysis_data || {}));
  }
  return redactDeep(out, known);
}

function pickState(row) {
  const { parseCoarseLocation } = require("./allowlist");
  const s = String(row.state || parseCoarseLocation(row.property_address).state || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
  return s.length === 2 ? { state: s } : {};
}

module.exports = { toReportView, reportPublicId, knownIdentity, isApproved, MODEL_OUTPUT_KEYS };
