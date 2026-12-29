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

// Party-email draft paragraphs are model text too. They are stored with analysis_data at approval but are
// never part of a view; the party email itself sends them, so they go through the same gate.
const PARTY_DRAFT_KEYS = ["emailBuyer", "emailSeller", "emailRealtor"];

// Tri-state vault read: { ok: false } when pii_enc is present but cannot be decrypted / parsed (e.g. wrong
// KEK), unlike decryptRowIdentity which silently returns {}. Publish gates must fail closed in that case.
function vaultIdentityStrict(row) {
  if (!row || row.pii_enc == null || row.pii_enc === "") return { ok: true, pii: {}, present: false };
  try {
    const { decryptField } = require("./crypto");
    const enc = typeof row.pii_enc === "string" ? JSON.parse(row.pii_enc) : row.pii_enc;
    const pii = JSON.parse(decryptField(enc, "inspection_reports:" + row.id + ":pii"));
    if (!pii || typeof pii !== "object" || Array.isArray(pii)) return { ok: false };
    return { ok: true, pii, present: true };
  } catch (_) { return { ok: false }; }
}

// Party names are not collected, but email local parts often contain them ("dana.doe@...").
function clientNameTokens(row, pii = {}) {
  return [pii.buyerEmail, pii.sellerEmail, pii.realtorEmail, row && row.buyer_email, row && row.seller_email, row && row.realtor_email]
    .filter(Boolean).flatMap((e) => String(e).split("@")[0].split(/[._+-]/)).filter((p) => p.length >= 4);
}

// Publish gate for APPROVED model output that leaves the system toward non-staff (party emails, approved
// non-staff report views): toPublicAnalysis(non-staff) -> redactDeep(vault identity values) -> assertPublishable.
// Party drafts are gated alongside when opts.partyDrafts is set. Returns
//   { ok: true, analysis, drafts }  or  { ok: false, reason: "vault" | "identity" | "gate" }.
// Never throws and never returns the offending text.
function gateApprovedAnalysis(row, opts = {}) {
  try {
    const vault = vaultIdentityStrict(row);
    if (!vault.ok) return { ok: false, reason: "vault" };
    let src = row && (row.analysis_data != null ? row.analysis_data : row.analysis);
    if (typeof src === "string") { try { src = JSON.parse(src); } catch (_) { return { ok: false, reason: "gate" }; } }
    if (src == null) src = {};
    if (typeof src !== "object" || Array.isArray(src)) return { ok: false, reason: "gate" };
    const known = knownIdentity(row, vault.pii).concat(clientNameTokens(row, vault.pii));
    // No identity to redact against (vault is {} or nothing is known) and no staff review on record: bare model
    // text cannot be gated, so withhold it (non-staff views, party emails). Rows with reviewed_at were read by staff.
    const vaultEmpty = !!vault.present && Object.keys(vault.pii).length === 0;
    if (!(row && row.reviewed_at) && (vaultEmpty || known.length === 0)) return { ok: false, reason: "identity" };
    const drafts = {};
    if (opts.partyDrafts) for (const k of PARTY_DRAFT_KEYS) if (typeof src[k] === "string") drafts[k] = src[k].slice(0, 2000);
    const { assertPublishable } = require("./redact");
    const gated = redactDeep({ analysis: toPublicAnalysis(src, { staff: false }), drafts }, known);
    assertPublishable(gated, known);
    return { ok: true, analysis: gated.analysis, drafts: gated.drafts };
  } catch (_) { return { ok: false, reason: "gate" }; }
}

function assignViewId(out, row, public_id, staff) {
  if (!out) return out;
  delete out.pii_enc; delete out.analysis_enc; delete out.analysis_archive_enc; delete out.analysis_archived_at; delete out.analysis_archive_handled_at; delete out.report_text_excerpt;
  delete out.license_hash;
  delete out.recipient_email_enc; delete out.recipient_email_hash; delete out.token_hash;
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

  let withholdModelOutput = !approved;
  if (approved) {
    delete out.completeness_flags;
    // Approved legacy rows can still hold raw, unredacted model output in analysis_data. Rebuild the model
    // fields from the gated copy (toPublicAnalysis -> redactDeep(vault values) -> assertPublishable); if the
    // gate fails or the vault cannot be decrypted, withhold all model output (safe minimal view). Fail closed.
    const g = gateApprovedAnalysis(row);
    if (!g.ok) withholdModelOutput = true;
    else {
      const a = g.analysis;
      const findings = [];
      for (const k of ["dealBreakers", "notableIssues", "minorObservations"]) if (Array.isArray(a[k])) findings.push(...a[k]);
      delete out.summary; delete out.findings;
      if (a.summary) out.summary = a.summary;
      if (findings.length) out.findings = findings;
      if (Object.keys(a).length) { out.analysis = a; out.analysis_data = a; } else { delete out.analysis; delete out.analysis_data; }
      if (gate && Object.keys(a).length) out.completeness_flags = completenessFlags(a);
    }
  }
  if (withholdModelOutput) {
    for (const k of MODEL_OUTPUT_KEYS) delete out[k];
    delete out.published_at;
    if (!approved) out.review_status = "pending";
  }
  const view = attachContractFields(assignViewId(redactDeep(out, known), row, public_id, false), row, ctx);
  if (approved && !withholdModelOutput) {
    // Final check on the assembled view (covers a row-level summary and anything redactDeep left behind).
    try { require("./redact").assertPublishable(view, known.concat(clientNameTokens(row, vaultIdentityStrict(row).pii || {}))); }
    catch (_) {
      for (const k of MODEL_OUTPUT_KEYS) delete view[k];
      delete view.published_at;
    }
  }
  // Legal ruling: per-report 0-100 sub-scores are staff-only. Strip at any depth for every non-staff view
  // (owner get_reports, invited share open, party-email response). Fail closed.
  return stripScoreFields(view);
}

function pickState(row) {
  const { parseCoarseLocation } = require("./allowlist");
  const s = String(row.state || parseCoarseLocation(row.property_address).state || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
  return s.length === 2 ? { state: s } : {};
}

module.exports = { toReportView, reportPublicId, inspectorPublicId, knownIdentity, decryptRowIdentity, isApproved, isArchived, MODEL_OUTPUT_KEYS, gateApprovedAnalysis, vaultIdentityStrict };
