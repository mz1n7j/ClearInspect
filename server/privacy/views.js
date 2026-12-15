// Route-level report views. Combines: allowlist serializer, staff-only fields (Document 4), k-gate
// (Document 1 §6), mandatory human review of model output (ops rule), redaction (defense in depth),
// and pseudonymous public_id. Every non-staff response about a report goes through toReportView.
const { toLegacyReportView, completenessFlags, toPublicAnalysis, stripScoreFields } = require("./allowlist");
const { gateRecord } = require("./kgate");
const { redactDeep } = require("./redact");
const { isInternalUuid } = require("./reportRef");

const LOCATION_KEYS = ["state", "metro", "county", "city", "zip3"];
// Fields derived from model output: hidden from non-staff until a staff reviewer approves the record.
const MODEL_OUTPUT_KEYS = ["summary", "findings", "analysis", "analysis_data", "completeness_flags", "trust_score", "balance_score",
  "completeness_score", "technical_score", "objectivity_score"];

function reportPublicId(row) {
  if (row && typeof row.public_id === "string" && /^rpt_/.test(row.public_id)) return row.public_id;
  if (!row || !row.id || !process.env.PUBLIC_ID_HMAC_KEY_B64) return undefined; // fail closed: omit
  try { return require("./crypto").publicId("rpt", row.id); } catch (_) { return undefined; }
}

// Identity values used to scrub model text before display. Prefer the pii_enc vault (what ingest
// writes today, and what the legacy backfill stored) and fall back to plaintext columns.
function decryptRowIdentity(row) {
  if (!row || !row.pii_enc) return {};
  try {
    const { decryptField } = require("./crypto");
    const enc = typeof row.pii_enc === "string" ? JSON.parse(row.pii_enc) : row.pii_enc;
    const pii = JSON.parse(decryptField(enc, `inspection_reports:${row.id}:pii`));
    return pii && typeof pii === "object" ? pii : {};
  } catch (_) { return {}; }
}

function knownIdentity(row = {}, extra = {}) {
  const pii = decryptRowIdentity(row);
  const addr = String(pii.propertyAddress || row.property_address || extra.propertyAddress || "");
  const [street, city] = addr.split(",").map((x) => x.trim());
  const license = pii.licenseNo || row.license_no || extra.licenseNo || "";
  const licenseDigits = String(license).replace(/\D/g, "");
  return [
    pii.inspectorName, pii.companyName, pii.licenseNo, pii.propertyAddress, pii.buyerEmail, pii.sellerEmail, pii.realtorEmail,
    row.inspector_name, row.company_name, row.license_no, street, city, row.buyer_email, row.seller_email, row.realtor_email,
    extra.inspectorName, extra.companyName, extra.licenseNo, extra.buyerEmail, extra.sellerEmail, extra.realtorEmail,
    licenseDigits && licenseDigits.length >= 3 ? licenseDigits : "",
  ].filter((v) => v && String(v).trim().length >= 3 && !/^unknown$/i.test(String(v).trim()));
}

function assignViewId(out, row, public_id, staff) {
  if (!out) return out;
  delete out.pii_enc; delete out.analysis_enc; delete out.report_text_excerpt;
  delete out.license_hash;
  // Every client (including staff) uses rpt_ public ids. Endpoints resolve them server-side.
  if (public_id) { out.id = public_id; out.public_id = public_id; out.reportPublicId = public_id; }
  else { delete out.id; delete out.reportPublicId; }
  if (out.id && isInternalUuid(out.id)) delete out.id;
  return out;
}

// Stable per-inspector pseudonym for staff Rankings. HMAC of the existing license_hash / blind
// index (never the raw name or license). Omit rather than invent a hash from plaintext.
function inspectorPublicId(row) {
  const hash = row && row.license_hash;
  if (!hash) return undefined;
  if (!process.env.PUBLIC_ID_HMAC_KEY_B64) return undefined;
  try { return require("./crypto").publicId("insp", String(hash)); } catch (_) { return undefined; }
}

function attachContractFields(out, row, ctx = {}) {
  if (!out) return out;
  if (row && row.status) out.status = row.status;
  if (ctx.isOwner || ctx.staff) out.impacted_sale = !!row.impacted_sale;
  if (ctx.staff) {
    const insp = inspectorPublicId(row);
    if (insp) out.inspector_public_id = insp;
    delete out.inspector_name;
    delete out.company_name;
    delete out.license_no;
    delete out.license_hash;
  }
  return out;
}

const isArchived = (row) => !!row && (row.status === "archived" || row.archived_at != null);
const isApproved = (row) => !!row && row.review_status === "approved" && !isArchived(row);

// ctx: { staff, isOwner, index (from kgate.buildGroupIndex/fetchGroupIndex), invited, lookupPopulation }
// Returns null when the viewer must not see the record at all.
function toReportView(row, ctx = {}) {
  if (!row) return null;
  // Archived reports are unpublished: hidden from every non-staff view (owner, invited share, k-gate).
  if (isArchived(row) && !ctx.staff) return null;
  const known = knownIdentity(row);
  const public_id = reportPublicId(row);

  if (ctx.staff) {
    const out = toLegacyReportView({ ...row, public_id }, { staff: true });
    out.review_status = row.review_status || "legacy_unreviewed";
    return attachContractFields(assignViewId(redactDeep(out, known), row, public_id, true), row, ctx);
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
  const view = attachContractFields(assignViewId(redactDeep(out, known), row, public_id, false), row, ctx);
  // Legal ruling: per-report 0-100 sub-scores are staff-only. Strip at any depth for every non-staff view
  // (owner get_reports, invited share open, party-email response). Fail closed.
  return stripScoreFields(view);
}

function pickState(row) {
  const { parseCoarseLocation } = require("./allowlist");
  const s = String(row.state || parseCoarseLocation(row.property_address).state || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
  return s.length === 2 ? { state: s } : {};
}

module.exports = { toReportView, reportPublicId, inspectorPublicId, knownIdentity, decryptRowIdentity, isApproved, isArchived, MODEL_OUTPUT_KEYS };
