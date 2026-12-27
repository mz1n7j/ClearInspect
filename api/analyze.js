// api/analyze.js — report ingest (quarantined, encrypted, human-reviewed), subscriber views, review queue.
// Privacy pipeline (InspectLegal Document 1 + QA contract rows 6-10 + ops review rule):
//  - Identity (inspector, company, license, address, party emails, exact date) is envelope-encrypted into
//    pii_enc; legacy plaintext columns are written as NULL. License lookups use a blind index.
//  - Text sent to the model passes scrubKnown + prepareForLLM (redact-before-send, fail closed).
//  - Model output is redacted, then stored ENCRYPTED in analysis_enc with review_status='pending'. It reaches a
//    shareable field (analysis_data / scores) only after a staff review_approve that passes the PII gate and is
//    recorded in the audit log. Non-staff never see unapproved model output.
//  - AI_ANALYSIS_ENABLED must be exactly "true" for any model call.
const crypto = require("crypto");
const { billingEnabled } = require("../server/billing");
const { requireUser, requireRole } = require("../server/auth");
const { isStaffRole } = require("../server/authz");
const { cors, sendError, newRequestId, noStore } = require("../server/http");
const { aiAnalysisEnabled } = require("../server/flags");
const { rateLimit, clientKey, addAiSpend } = require("../server/rateLimit");
const { writeAnalysisData, hydrateReportSecrets, writeShareToken, writeRecipientEmail } = require("../server/privacy/atRest");
const { safeLog } = require("../server/privacy/log");
const { prepareForLLM } = require("../server/privacy/llm");
const { redactDeep, scrubKnown, assertPublishable, scanDeep, stripEmailDrafts } = require("../server/privacy/redact");
const { parseCoarseLocation, decadeLabel, toPublicAnalysis, STAFF_ANALYSIS_FIELDS, scrubScoreText } = require("../server/privacy/allowlist");
const { fetchGroupIndex } = require("../server/privacy/kgate");
const { toReportView, reportPublicId, knownIdentity, isApproved, isArchived, gateApprovedAnalysis } = require("../server/privacy/views");
const { findReport: resolveReport } = require("../server/privacy/reportRef");
const { allowedPhotoKey, MAX_PHOTO_PATHS } = require("../server/privacy/photoPath");
const { writeAudit } = require("../server/audit");
const ANALYSIS_SYSTEM = require("../server/prompts/analysis-system");
const { consentCaptureEnabled } = require("../server/val/flags");
const { parseFreeAddress, addressHash } = require("../server/val/normalize");
const { parseSharingConsent } = require("../server/val/consent");

// VAL Sharing Consent (spec v0.2 §5): explicit, default-false opt-in at upload, plus the normalized address blind
// index used for equality matching. Written only once migration 0009 is applied (UPLOAD_SHARING_CONSENT_ENABLED or
// VAL_ENABLED on the server); otherwise these columns are not sent at all.
function valIngestColumns(sharingConsent, propertyAddress, now) {
  if (!consentCaptureEnabled()) return {};
  const parsed = parseSharingConsent(sharingConsent);
  const consent = parsed.consent;
  const p = parseFreeAddress(propertyAddress);
  return {
    val_sharing_consent: consent,
    val_sharing_consent_source: consent ? "upload_checkbox" : null,
    val_sharing_consent_version: consent ? parsed.version : null,
    val_sharing_consented_at: consent ? now.toISOString() : null,
    val_sharing_client_consented_at: consent ? parsed.clientConsentedAt : null,
    address_hash: p.ok ? addressHash(p.canonical) : null,
    address_match_status: p.ok ? "confident" : "unconfirmed",
  };
}

// P0 hotfix contract (frontend paused state): fixed copy only, no details. Nothing is stored or sent to the model.
const AI_DISABLED_BODY = Object.freeze({
  error: "AI_ANALYSIS_DISABLED",
  code: "AI_ANALYSIS_DISABLED",
  status: "paused",
  aiAnalysis: "disabled",
  stored: false,
  message: "AI analysis is paused during beta while reports go through manual privacy review. Your report was not uploaded or stored.",
});

const ROUTE = "/api/analyze";
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const piiAad = (id) => `inspection_reports:${id}:pii`;
const analysisAad = (id) => `inspection_reports:${id}:analysis`;

module.exports = async function handler(req, res) {
  if (cors(req, res)) return;
  noStore(res);
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  const AK = process.env.ANTHROPIC_API_KEY;
  const ATTOM = process.env.ATTOM_API_KEY;
  const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";
  const requestId = newRequestId();
  const body = req.body || {};
  const { mode } = body;
  const log = (level, msg, f = {}) => safeLog(level, msg, { route: ROUTE, action: String(mode || ""), requestId, ...f });

  // Model calls happen only when AI_ANALYSIS_ENABLED === "true" (checked by every caller before claude()).
  async function claude(system, user, tokens, sonnet) {
    if (!aiAnalysisEnabled()) { const e = new Error("AI_ANALYSIS_DISABLED"); e.code = "AI_ANALYSIS_DISABLED"; throw e; }
    if (!AK) { const e = new Error("AI_NOT_CONFIGURED"); e.code = "AI_NOT_CONFIGURED"; throw e; }
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": AK, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: sonnet ? "claude-sonnet-4-5" : "claude-haiku-4-5", max_tokens: tokens || 1000, system, messages: [{ role: "user", content: user }] }),
    });
    const d = await r.json();
    if (!r.ok) { const e = new Error("AI_UPSTREAM_ERROR"); e.code = "AI_UPSTREAM_ERROR"; throw e; } // never echo upstream text
    return d.content?.find((b) => b.type === "text")?.text || "{}";
  }

  function parseJSON(str) {
    // Find outermost { ... } by char code scan
    let first = -1, last = -1;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c === 123 && first === -1) first = i;
      if (c === 125) last = i;
    }
    if (first === -1 || last <= first) throw new Error("No JSON object found");
    let s = str.slice(first, last + 1);
    // Fix unescaped newlines inside string values
    let inStr = false, esc = false, out = "";
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (esc) { out += c; esc = false; continue; }
      if (c === "\\") { out += c; esc = true; continue; }
      if (c === '"') { inStr = !inStr; out += c; continue; }
      if (inStr && c === "\n") { out += "\\n"; continue; }
      if (inStr && c === "\r") { out += "\\r"; continue; }
      if (inStr && c === "\t") { out += "\\t"; continue; }
      out += c;
    }
    const attempts = [out, out.replace(/,([\s\n]*[}\]])/g, "$1")];
    for (const a of attempts) {
      try { const r = JSON.parse(a); if (r && typeof r === "object") return r; } catch {}
    }
    throw new Error("JSON parse failed. Preview: " + out.slice(0, 200));
  }

  const sbHeaders = { "apikey": SK, "Authorization": `Bearer ${SK}` };
  async function sbPost(path, rowBody) {
    if (!SB || !SK) { log("error", "sbPost skipped: db not configured"); return null; }
    try {
      const r = await fetch(`${SB}/rest/v1/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...sbHeaders, "Prefer": "return=representation" }, body: JSON.stringify(rowBody) });
      const text = await r.text();
      if (!r.ok) { log("error", "sbPost failed", { status: r.status }); return null; }
      const d = text ? JSON.parse(text) : null;
      return Array.isArray(d) ? d[0] : d;
    } catch (_) { log("error", "sbPost threw"); return null; }
  }
  async function sbPatch(path, rowBody) {
    if (!SB || !SK) { log("error", "sbPatch skipped: db not configured"); return false; }
    // analysis_archive_enc (legacy raw-data archive, written only by scripts/migrate-legacy-analysis.js) and its
    // timestamps analysis_archived_at / analysis_archive_handled_at are never overwritten or nulled by any API path.
    if (rowBody && ["analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at"].some((k) => Object.prototype.hasOwnProperty.call(rowBody, k))) { log("error", "sbPatch refused: protected column"); return false; }
    try {
      const r = await fetch(`${SB}/rest/v1/${path}`, { method: "PATCH", headers: { "Content-Type": "application/json", ...sbHeaders, "Prefer": "return=representation" }, body: JSON.stringify(rowBody) });
      const text = await r.text();
      if (!r.ok) { log("error", "sbPatch failed", { status: r.status }); return false; }
      if (text === "[]") { log("error", "sbPatch matched 0 rows"); return false; }
      return true;
    } catch (_) { log("error", "sbPatch threw"); return false; }
  }
  async function sbGet(path) {
    if (!SB || !SK) { log("error", "sbGet skipped: db not configured"); return []; }
    try {
      const r = await fetch(`${SB}/rest/v1/${path}`, { headers: sbHeaders });
      const text = await r.text();
      if (!r.ok) { log("error", "sbGet failed", { status: r.status }); return []; }
      const d = text ? JSON.parse(text) : [];
      return Array.isArray(d) ? d : [];
    } catch (_) { log("error", "sbGet threw"); return []; }
  }
  // Clients address reports by public_id (rpt_...). Raw UUIDs are still accepted for back-compat but never emitted.
  async function findReport(ref, cols) { return resolveReport(sbGet, ref, cols); }
  const decryptJSON = (enc, aad) => {
    if (!enc) return null;
    const { decryptField } = require("../server/privacy/crypto");
    return JSON.parse(decryptField(typeof enc === "string" ? JSON.parse(enc) : enc, aad));
  };
  // Party emails / identity: encrypted vault first, then legacy plaintext columns (pre-0003 rows).
  function identityOf(row) {
    let pii = {};
    try { pii = decryptJSON(row.pii_enc, piiAad(row.id)) || {}; } catch (_) { pii = {}; }
    return {
      inspectorName: pii.inspectorName || row.inspector_name || "", companyName: pii.companyName || row.company_name || "",
      licenseNo: pii.licenseNo || row.license_no || "", propertyAddress: pii.propertyAddress || row.property_address || "",
      buyerEmail: pii.buyerEmail || row.buyer_email || "", sellerEmail: pii.sellerEmail || row.seller_email || "",
      realtorEmail: pii.realtorEmail || row.realtor_email || "",
    };
  }
  const knownFromIdentity = (idn) => knownIdentity({}, idn).concat(clientNames(idn));
  // Party names are not collected, but email local parts often contain them ("dana.doe@...").
  const clientNames = (idn) => [idn.buyerEmail, idn.sellerEmail, idn.realtorEmail].filter(Boolean)
    .flatMap((e) => String(e).split("@")[0].split(/[._+-]/)).filter((p) => p.length >= 4);

  async function viewer() {
    const user = await requireUser(req, res, { SB, SK });
    if (!user) return null;
    const role = await requireRole(user, ["admin", "buyer", "seller", "realtor", "inspector", "dispute_analyst"], { SB, SK });
    return { user, role, staff: isStaffRole(role) };
  }

  try {
    // ── PARSE MODE ─────────────────────────────────────────── (contract row 6)
    // Returns ONLY coarse property facts. Inspector/company/license/street/ZIP5/party emails are never returned.
    if (mode === "parse") {
      const user = await requireUser(req, res, { SB, SK });
      if (!user) return;
      const reportText = String(body.reportText || "");
      if (reportText.trim().length < 10) return res.status(400).json({ error: "Report text too short." });
      const local = localCoarseExtract(reportText);
      let parsed = local;
      if (aiAnalysisEnabled()) {
        // Redact-before-send; the model sees no names, addresses, licenses, emails or exact dates.
        let clean;
        try { clean = prepareForLLM(reportText.length > 16000 ? reportText.slice(0, 11000) + "\n...\n" + reportText.slice(-5000) : reportText); }
        catch (_) { return sendError(res, 422, "LLM_INPUT_NOT_CLEAN", requestId); }
        try {
          const raw = await claude(
            `You extract coarse property facts from a redacted home inspection report. Return ONLY raw JSON: {"state":"<2-letter or empty>","propertyType":"<e.g. Single family, Townhome, Condo, or empty>","yearBuilt":"<4-digit year or empty>"}. Never return names, companies, license numbers, addresses, emails or dates.`,
            `Report (redacted):\n\n${clean}`, 300, false);
          const m = parseJSON(raw);
          parsed = {
            ...local,
            state: local.state || (/^[A-Z]{2}$/i.test(String(m.state || "")) ? String(m.state).toUpperCase() : ""),
            propertyType: local.propertyType || String(m.propertyType || "").replace(/[^A-Za-z /-]/g, "").slice(0, 40),
            yearBuilt: local.yearBuilt || (/^(1[89]|20)\d{2}$/.test(String(m.yearBuilt || "")) ? String(m.yearBuilt) : ""),
          };
        } catch (_) { log("error", "parse model call failed", { code: "AI_PARSE_FAILED" }); }
      }
      return res.status(200).json({ parsed: pickParsed(parsed), aiAnalysis: aiAnalysisEnabled() ? "enabled" : "disabled" });
    }

    // ── ANALYZE MODE (ingest) ────────────────────────────────── (contract row 7)
    if (mode === "analyze") {
      const user = await requireUser(req, res, { SB, SK });
      if (!user) return;
      const rl = await rateLimit({ SB, SK, bucket: "ingest", key: clientKey(req, user.id), limit: 20, windowMs: 3600_000 });
      if (!rl.ok) return res.status(429).json({ error: "RATE_LIMITED", requestId });
      // Flag off (or missing spend cap) => no model call at all, and nothing is stored.
      if (!aiAnalysisEnabled()) return res.status(503).json({ ...AI_DISABLED_BODY, requestId });
      const spend = await addAiSpend({ SB, SK, usd: 0.08 });
      if (!spend.ok) return res.status(429).json({ error: "AI_SPEND_CAP", requestId });
      const userId = user.id;
      const { reportText, inspectorName, companyName, licenseNo, propertyAddress, inspectionDate, yearBuilt, homeAge, propertyType, sqft, buyerEmail, sellerEmail, realtorEmail, photos } = body;
      if (!reportText || String(reportText).trim().length < 10) return res.status(400).json({ error: "Report text too short." });

      const profiles = await sbGet(`profiles?id=eq.${encodeURIComponent(userId)}&select=role,subscription_status,inspection_count`);
      const profile = profiles[0];
      if (billingEnabled() && (profile?.role === "realtor" || profile?.role === "inspector")) {
        const status = profile.subscription_status;
        if (status !== "active" && status !== "trial" && status !== "canceling") {
          return res.status(403).json({ code: "SUBSCRIPTION_REQUIRED", message: "Your subscription is inactive. Please subscribe to continue uploading reports." });
        }
      }

      // Fail closed before storing anything if encryption / pseudonym keys are missing.
      let enc;
      try { enc = require("../server/privacy/crypto"); enc.publicId("rpt", "probe"); enc.blindIndex("probe"); enc.encryptField("probe", "probe"); }
      catch (_) { log("error", "privacy keys missing", { code: "PRIVACY_KEYS_MISSING" }); return sendError(res, 503, "PRIVACY_KEYS_MISSING", requestId); }

      const id = crypto.randomUUID();
      const public_id = enc.publicId("rpt", id);
      const loc = parseCoarseLocation(propertyAddress);
      const inspDate = normalizeDate(inspectionDate);
      const identity = {
        inspectorName: str(inspectorName), companyName: str(companyName), licenseNo: str(licenseNo), propertyAddress: str(propertyAddress),
        buyerEmail: str(buyerEmail), sellerEmail: str(sellerEmail), realtorEmail: str(realtorEmail), inspectionDate: inspDate,
      };
      const known = knownFromIdentity(identity);
      const licenseDigits = identity.licenseNo.replace(/\D/g, "");
      const now = new Date();

      // ── RESOLVE PROPERTY FACTS (request > ATTOM > report text) ──
      let resolvedYear = yearBuilt ? Number(yearBuilt) : null;
      let resolvedAge = homeAge ? Number(homeAge) : null;
      let resolvedType = propertyType || null;
      let resolvedSqft = sqft ? Number(sqft) : null;
      let yearSource = resolvedYear ? "provided" : null;
      if (!resolvedYear && propertyAddress && ATTOM) {
        const attom = await attomLookup(propertyAddress, ATTOM);
        if (attom && attom.yearBuilt) { resolvedYear = attom.yearBuilt; resolvedAge = attom.homeAge; resolvedType = resolvedType || attom.propertyType; resolvedSqft = resolvedSqft || attom.sqft; yearSource = "attom"; }
      }
      if (!resolvedYear) {
        const m = String(reportText).match(/(?:year built|built in|constructed in|year of construction)[:\s]+([12][90]\d{2})/i);
        if (m) { resolvedYear = parseInt(m[1], 10); yearSource = "report"; }
      }
      if (resolvedYear && resolvedAge == null) resolvedAge = now.getFullYear() - resolvedYear;

      // Photos may only be attached under the caller's user-id prefix (or this report's id). Reject the
      // whole ingest if any path is outside that, malformed, too long, or too many (P10) — never silently drop
      // or truncate. The canonical (strict-normalised) key is what gets stored.
      const attachedPhotos = [];
      const photoList = Array.isArray(photos) ? photos : [];
      const rejectPhotos = () => res.status(400).json({ error: "PHOTO_PATH_REJECTED", code: "PHOTO_PATH_REJECTED" });
      if (photoList.length > MAX_PHOTO_PATHS) return rejectPhotos();
      const photoBucket = process.env.INSPECTION_PHOTO_BUCKET || "inspection-photos";
      for (const p of photoList) {
        if (!p || typeof p !== "object") continue;
        if (p.path == null) continue;
        const key = allowedPhotoKey(p.path, { userId, reportId: id, publicId: public_id, bucket: photoBucket });
        if (!key) return rejectPhotos();
        attachedPhotos.push({ path: key, section: str(p.section).slice(0, 60), item: str(p.item).slice(0, 120), weight: str(p.weight).slice(0, 20), condition: str(p.condition).slice(0, 40) });
      }

      // Save the quarantined record FIRST. No plaintext identity, no excerpt; reports are retained (never auto-purged).
      const saved = await sbPost("inspection_reports", {
        id, public_id, submitted_by: userId,
        inspector_name: null, company_name: null, license_no: null, property_address: null,
        buyer_email: null, seller_email: null, realtor_email: null, report_text_excerpt: null,
        inspection_date: null,
        pii_enc: enc.encryptField(JSON.stringify(identity), piiAad(id)),
        license_hash: licenseDigits ? enc.blindIndex(`${loc.state || "XX"}|${licenseDigits}`) : null,
        state: loc.state || null, city: loc.city || null, zip3: loc.zip3 || null,
        report_year: inspDate ? Number(inspDate.slice(0, 4)) : now.getFullYear(),
        year_built: resolvedYear || null, property_type: resolvedType || null,
        report_photos: attachedPhotos,
        status: "analyzing", review_status: "pending",
        ...valIngestColumns(body.sharingConsent, identity.propertyAddress, now),
        quarantined_at: now.toISOString(),
        created_at: now.toISOString(),
      });
      if (!saved) return sendError(res, 500, "INGEST_SAVE_FAILED", requestId);

      // Model input: known identity scrubbed + regex redaction + clean-scan gate. Only state and age context.
      let clean;
      try { clean = prepareForLLM(scrubKnown(String(reportText).slice(0, 100000), known).replace(/\r/g, "").replace(/\n+/g, " ")); }
      catch (_) {
        await sbPatch(`inspection_reports?id=eq.${id}`, { status: "failed" });
        return sendError(res, 422, "LLM_INPUT_NOT_CLEAN", requestId);
      }
      const homeAgeLabel = resolvedYear ? `about ${resolvedAge} years old (built in the ${decadeLabel(resolvedYear)})` : "Age unknown — base judgment on visible wear and report context";
      const raw = await claude(ANALYSIS_SYSTEM,
        `Property state: ${loc.state || "unknown"}${resolvedType ? " | Type: " + resolvedType : ""}

SCORING CONTEXT: This home is ${homeAgeLabel}. Use this to determine which findings are age-appropriate normal wear vs genuine defects. A ${resolvedAge || "unknown"}-year-old home will naturally have: ${resolvedAge >= 10 ? "worn caulk, minor paint chips, carpet wear, weatherstripping wear, minor hardware looseness, small settling cracks — these are NORMAL and should not be flagged as defects or used to lower scores" : "most systems near-new, minimal cosmetic wear expected"}.
Do not include any person, company, license number, address or contact detail in your output.

REPORT TEXT (redacted):
${clean}`, 3000, true);

      let analysis;
      try { analysis = parseJSON(raw); }
      catch (_) {
        log("error", "analysis parse failed", { code: "AI_PARSE_FAILED" }); // never log model output
        await sbPatch(`inspection_reports?id=eq.${id}`, { status: "failed" });
        return sendError(res, 502, "AI_PARSE_FAILED", requestId);
      }
      const keep = pickKeys(analysis, [...STAFF_ANALYSIS_FIELDS, "emailBuyer", "emailSeller", "emailRealtor"]);
      const redacted = redactDeep(keep, known); // redaction BEFORE storage (still pending human review)

      const ok = await sbPatch(`inspection_reports?id=eq.${id}`, {
        status: "complete", review_status: "pending",
        analysis_enc: enc.encryptField(JSON.stringify(redacted), analysisAad(id)),
        analysis_data: null, completed_at: new Date().toISOString(),
      });
      if (!ok) return sendError(res, 500, "INGEST_SAVE_FAILED", requestId);
      if (profile) await sbPatch(`profiles?id=eq.${encodeURIComponent(userId)}`, { inspection_count: (profile.inspection_count || 0) + 1 });
      await writeAudit({ SB, SK }, { actor: userId, action: "ingest_quarantined", target_type: "report", target_id: public_id, request_id: requestId, item_count: 1 });

      // No analysis text, scores, party emails or echoes until a staff reviewer approves.
      return res.status(200).json({
        id: public_id, public_id, reportId: public_id, reportPublicId: public_id, status: "needs_review", saved: true,
        propertyData: { yearBuiltDecade: resolvedYear ? decadeLabel(resolvedYear) : null, propertyType: resolvedType || null, source: resolvedYear ? yearSource : "unknown" },
      });
    }

    // ── STAFF REVIEW QUEUE ────────────────────────────────────
    if (mode === "review_queue" || mode === "review_approve" || mode === "review_reject") {
      const v = await viewer();
      if (!v) return;
      if (!v.staff) return res.status(403).json({ error: "FORBIDDEN" });
      const REVIEW_COLS = "id,public_id,state,report_year,year_built,property_type,review_status,analysis_enc,pii_enc,inspector_name,company_name,license_no,property_address,buyer_email,seller_email,realtor_email,created_at";

      if (mode === "review_queue") {
        const rows = await sbGet(`inspection_reports?review_status=eq.pending&analysis_enc=not.is.null&select=${REVIEW_COLS}&order=created_at.asc&limit=50`);
        const items = rows.map((r) => {
          let a = null;
          try { a = decryptJSON(r.analysis_enc, analysisAad(r.id)); } catch (_) { a = null; }
          const known = knownFromIdentity(identityOf(r));
          const candidate = a ? toPublicAnalysis(a, { staff: true }) : null;
          if (candidate) for (const k of ["emailBuyer", "emailSeller", "emailRealtor"]) if (typeof a[k] === "string") candidate[k] = a[k].slice(0, 2000);
          let gate = [];
          try { if (candidate) assertPublishable(candidate, known); } catch (e) { gate = (e.findings || []).map((f) => ({ path: f.path, type: f.type })); }
          return { public_id: reportPublicId(r), state: r.state || undefined, inspection_year: r.report_year, year_built_decade: decadeLabel(r.year_built),
            property_type: r.property_type || undefined, analysis: candidate ? redactDeep(candidate, known) : null, gate_findings: gate, decrypt_ok: !!a };
        });
        return res.status(200).json({ items });
      }

      const row = await findReport(body.reportId, REVIEW_COLS);
      if (!row) return res.status(404).json({ error: "Report not found." });
      const pid = reportPublicId(row) || null;
      if (row.review_status !== "pending") return res.status(409).json({ error: "NOT_PENDING" });

      if (mode === "review_reject") {
        const audited = await writeAudit({ SB, SK }, { actor: v.user.id, action: "review_reject", target_type: "report", target_id: pid, request_id: requestId, item_count: 1 });
        if (!audited) return sendError(res, 500, "AUDIT_WRITE_FAILED", requestId);
        const ok = await sbPatch(`inspection_reports?id=eq.${encodeURIComponent(row.id)}`, { review_status: "rejected", reviewed_by: v.user.id, reviewed_at: new Date().toISOString(), analysis_enc: null });
        return ok ? res.status(200).json({ success: true, review_status: "rejected" }) : sendError(res, 500, "REVIEW_SAVE_FAILED", requestId);
      }

      // review_approve: reviewer may submit an edited analysis; either way the PII gate must be clean.
      // A pending row with no encrypted analysis (e.g. a migrated legacy row) is never published from here, not even
      // from a reviewer-supplied body: approve those with scripts/migrate-legacy-analysis.js --approve.
      const encEmpty = row.analysis_enc == null || row.analysis_enc === "" || row.analysis_enc === "null" ||
        (typeof row.analysis_enc === "object" && !Array.isArray(row.analysis_enc) && Object.keys(row.analysis_enc).length === 0);
      if (encEmpty) return res.status(409).json({ error: "NO_ANALYSIS", code: "NO_ANALYSIS" });
      let stored = null;
      try { stored = decryptJSON(row.analysis_enc, analysisAad(row.id)); } catch (_) { stored = null; }
      const candidate = body.analysis && typeof body.analysis === "object" ? body.analysis : stored;
      if (!candidate) return res.status(409).json({ error: "NO_ANALYSIS" });
      // Party-email paragraphs are model text too: they go through the same gate and are stored alongside.
      const known = knownFromIdentity(identityOf(row));
      const emailText = {};
      for (const k of ["emailBuyer", "emailSeller", "emailRealtor"]) if (typeof candidate[k] === "string") emailText[k] = redactDeep(candidate[k].slice(0, 2000), known);
      const publishable = { ...toPublicAnalysis(candidate, { staff: true }), ...emailText };
      try { assertPublishable(publishable, known); }
      catch (e) {
        const types = [...new Set((e.findings || []).map((f) => f.type))];
        await writeAudit({ SB, SK }, { actor: v.user.id, action: "review_gate_blocked", target_type: "report", target_id: pid, request_id: requestId, item_count: (e.findings || []).length, meta: { finding_types: types } });
        return res.status(422).json({ error: "PII_GATE_BLOCKED", requestId, findings: (e.findings || []).map((f) => ({ path: f.path, type: f.type })) });
      }
      const reviewedAt = new Date().toISOString();
      // Audit FIRST: if the approval cannot be recorded, nothing is published.
      const audited = await writeAudit({ SB, SK }, { actor: v.user.id, action: "review_approve", target_type: "report", target_id: pid, request_id: requestId, item_count: 1, meta: { result: "approved" } });
      if (!audited) return sendError(res, 500, "AUDIT_WRITE_FAILED", requestId);
      const ok = await sbPatch(`inspection_reports?id=eq.${encodeURIComponent(row.id)}`, {
        review_status: "approved", reviewed_by: v.user.id, reviewed_at: reviewedAt, published_at: reviewedAt,
        // At-rest copy in analysis_data_enc; analysis_data keeps the published, gated copy that main's
        // readers (share open, inspector/yearly aggregates, VAL view, deletion + legacy-migration scripts) rely on.
        ...writeAnalysisData(row.id, publishable), analysis_data: publishable, analysis_enc: null,
        trust_score: num(publishable.trustScore), balance_score: num(publishable.balanceScore), completeness_score: num(publishable.completenessScore),
        technical_score: num(publishable.technicalScore), objectivity_score: num(publishable.objectivityScore),
        inspector_grade: publishable.inspectorGrade || null, fraud_risk: publishable.fraudRisk || null, // staff-only columns
      });
      if (!ok) {
        await writeAudit({ SB, SK }, { actor: v.user.id, action: "review_approve_failed", target_type: "report", target_id: pid, request_id: requestId, item_count: 0 });
        return sendError(res, 500, "REVIEW_SAVE_FAILED", requestId);
      }
      return res.status(200).json({ success: true, review_status: "approved", reportPublicId: pid, reviewed_at: reviewedAt });
    }

    // ── RESEND EMAIL MODE (log only; owner/admin) ─────────────
    if (mode === "resend_email") {
      const v = await viewer();
      if (!v) return;
      const report = await findReport(body.reportId, "id,submitted_by,created_at,review_status,status,archived_at");
      if (!report) return res.status(404).json({ error: "Report not found." });
      if (isArchived(report)) return res.status(409).json({ error: "REPORT_ARCHIVED", code: "REPORT_ARCHIVED" });
      if (!v.staff && report.submitted_by !== v.user.id) return res.status(403).json({ error: "FORBIDDEN" });
      if (report.created_at < new Date(Date.now() - 5 * 365 * 864e5).toISOString()) return res.status(403).json({ error: "Reports older than 5 years cannot be resent." });
      const recipientType = ["buyer", "seller", "realtor"].includes(body.recipientType) ? body.recipientType : null;
      await sbPost("email_sends", { report_id: report.id, recipient_type: recipientType, sent_at: new Date().toISOString(), expires_at: new Date(Date.now() + 5 * 365 * 864e5).toISOString() });
      return res.status(200).json({ success: true });
    }

    // ── SEND PARTY EMAILS (approved reports only) ─────────────
    if (mode === "send_party_emails") {
      const v = await viewer();
      if (!v) return;
      const report = await findReport(body.reportId, "id,public_id,submitted_by,review_status,reviewed_at,pii_enc,buyer_email,seller_email,realtor_email,analysis_data,analysis_data_enc,created_at,status,archived_at");
      if (!report) return res.status(404).json({ error: "Report not found." });
      if (isArchived(report)) return res.status(409).json({ error: "REPORT_ARCHIVED", code: "REPORT_ARCHIVED" });
      if (!v.staff && report.submitted_by !== v.user.id) return res.status(403).json({ error: "FORBIDDEN" });
      if (!isApproved(report)) return res.status(409).json({ error: "REPORT_PENDING_REVIEW" });
      Object.assign(report, hydrateReportSecrets(report));
      const emailRl = await rateLimit({ SB, SK, bucket: "email", key: clientKey(req, v.user.id), limit: 20, windowMs: 3600_000 });
      if (!emailRl.ok) return res.status(429).json({ error: "RATE_LIMITED", requestId });
      // Legacy approved rows can hold raw model output in analysis_data. Email content is built ONLY from the
      // gated copy: toPublicAnalysis(non-staff) -> redactDeep(vault identity) -> assertPublishable, with the
      // party drafts gated alongside. Any failure, or a vault that cannot be decrypted: send nothing.
      const pub = gateApprovedAnalysis(report, { partyDrafts: true });
      if (!pub.ok) {
        if (pub.reason === "vault") { log("error", "party emails blocked: identity vault unavailable"); return res.status(503).json({ error: "PARTY_EMAIL_VAULT_UNAVAILABLE", code: "PARTY_EMAIL_VAULT_UNAVAILABLE" }); }
        log("warn", "party emails blocked: publish gate");
        return res.status(422).json({ error: "PARTY_EMAIL_NOT_PUBLISHABLE", code: "PARTY_EMAIL_NOT_PUBLISHABLE" });
      }
      const idn = identityOf(report);
      const a = pub.analysis;
      const d = pub.drafts;
      const notified = [];
      for (const p of [{ type: "buyer", to: idn.buyerEmail, body: d.emailBuyer }, { type: "seller", to: idn.sellerEmail, body: d.emailSeller }, { type: "realtor", to: idn.realtorEmail, body: d.emailRealtor }]) {
        const to = String(p.to || "").trim();
        if (!to) continue;
        const shareToken = await createShareToken(SB, SK, report.id, to);
        const reportUrl = shareToken ? `${SITE_URL}?shared=${shareToken}` : SITE_URL;
        const ok = await sendPartyEmail({ to, role: p.type, body: p.body, analysis: a, reportUrl });
        if (ok) { notified.push(p.type); await sbPost("email_sends", { report_id: report.id, recipient_type: p.type, sent_at: new Date().toISOString(), expires_at: new Date(Date.now() + 5 * 365 * 864e5).toISOString() }); }
      }
      return res.status(200).json({ success: true, notified, report: toReportView(report, { staff: v.staff, isOwner: true }) });
    }

    // ── GET REPORTS DASHBOARD ───────────────────────────────── (contract row 8)
    if (mode === "get_reports") {
      const v = await viewer();
      if (!v) return;
      const { search, filterYear, filterRisk } = body;
      const REPORT_COLS = "id,public_id,property_address,state,city,zip3,county,metro,report_year,inspection_date,trust_score,balance_score,completeness_score,technical_score,objectivity_score,inspector_grade,fraud_risk,analysis_data,analysis_data_enc,review_status,reviewed_at,created_at,completed_at,published_at,status,archived_at,submitted_by,year_built,property_type,inspector_name,company_name,license_no,license_hash,buyer_email,seller_email,realtor_email,pii_enc,impacted_sale";
      // P0 hotfix rule kept: non-staff queries never read fraud_risk / inspector_grade (staff-only).
      // Legal ruling: the 0-100 sub-score columns are staff-only too, so non-staff queries never read them.
      const NON_STAFF_HIDDEN_COLS = new Set(["fraud_risk", "inspector_grade", "license_hash",
        "trust_score", "balance_score", "completeness_score", "technical_score", "objectivity_score"]);
      const cols = v.staff ? REPORT_COLS : REPORT_COLS.split(",").filter((c) => !NON_STAFF_HIDDEN_COLS.has(c)).join(",");
      let query = `inspection_reports?select=${cols}&order=created_at.desc&limit=100`;
      if (/^\d{4}$/.test(String(filterYear || ""))) query += `&report_year=eq.${filterYear}`;
      if (v.staff && /^(Low|Moderate|High)$/.test(String(filterRisk || ""))) query += `&fraud_risk=eq.${filterRisk}`; // staff-only filter
      // Individual report list: non-staff see ONLY their own reports (matches main/#1). Other users' reports,
      // even staff-approved ones, never appear here; k-gated aggregates are served separately.
      if (!v.staff) query += `&submitted_by=eq.${encodeURIComponent(v.user.id)}&archived_at=is.null`;
      const rows = await sbGet(query);
      const index = v.staff ? null : await fetchGroupIndex(sbGet);
      let reports = [];
      for (const r of rows) {
        const isOwner = r.submitted_by === v.user.id;
        if (!v.staff && !isOwner) continue; // defense in depth: own reports only
        if (!v.staff && isArchived(r)) continue; // unpublished: hidden from every non-staff view
        const out = toReportView(hydrateReportSecrets(r), { staff: v.staff, isOwner, index });
        if (!out) continue;
        out.can_flag = isOwner; // impacted_sale is owner-writable only
        reports.push(out);
      }
      if (search) {
        const q = String(search).toLowerCase().slice(0, 64);
        reports = reports.filter((r) => [r.state, r.metro, r.county, r.city, r.zip3, r.public_id, r.property_type].some((x) => String(x || "").toLowerCase().includes(q)));
      }
      return res.status(200).json({ reports, viewerRole: v.role });
    }

    // ── DELETE REPORT (admin only): archive / unpublish. The action name is unchanged so the
    // frontend keeps working. Reports, photos, children and the identity vault are NEVER hard-deleted
    // (privacy policy). Hidden from every non-staff view and from rankings. Refused under legal hold.
    if (mode === "delete_report") {
      const v = await viewer();
      if (!v) return;
      if (v.role !== "admin") return res.status(403).json({ error: "Only admins can delete reports." });
      const report = await findReport(body.reportId, "id,public_id,status,archived_at,legal_hold");
      if (!report) return res.status(404).json({ error: "Report not found." });
      if (report.legal_hold === true) return res.status(403).json({ error: "LEGAL_HOLD", code: "LEGAL_HOLD" });
      // Fail closed if we could not read the hold flag (migration 0008 not applied).
      if (report.legal_hold !== false) return sendError(res, 503, "LEGAL_HOLD_COLUMN_MISSING", requestId);
      if (isArchived(report)) return res.status(200).json({ success: true, archived: true });
      const nowIso = new Date().toISOString();
      const ok = await sbPatch(`inspection_reports?id=eq.${encodeURIComponent(report.id)}&legal_hold=eq.false`, {
        status: "archived", archived_at: nowIso, archived_by: v.user.id, published_at: null,
      });
      if (!ok) return sendError(res, 500, "ARCHIVE_FAILED", requestId);
      await writeAudit({ SB, SK }, { actor: v.user.id, action: "report_archive", target_type: "report", target_id: reportPublicId(report) || null, request_id: requestId, item_count: 1, meta: { kind: "unpublish" } });
      return res.status(200).json({ success: true, archived: true });
    }

    // ── FLAG SALE IMPACT (realtor who loaded the report, or admin) ──
    if (mode === "flag_impact") {
      const v = await viewer();
      if (!v) return;
      const report = await findReport(body.reportId, "id,submitted_by,status,archived_at");
      if (!report) return res.status(404).json({ error: "Report not found." });
      if (isArchived(report)) return res.status(409).json({ error: "REPORT_ARCHIVED", code: "REPORT_ARCHIVED" });
      if (report.submitted_by !== v.user.id) return res.status(403).json({ error: "Only the report owner can flag a sale impact." });
      const flag = !!body.impacted;
      const ok = await sbPatch(`inspection_reports?id=eq.${encodeURIComponent(report.id)}`, { impacted_sale: flag, impacted_sale_at: flag ? new Date().toISOString() : null, impacted_sale_by: flag ? v.user.id : null });
      if (!ok) return sendError(res, 500, "FLAG_UPDATE_FAILED", requestId);
      return res.status(200).json({ success: true, impacted: flag });
    }

    return res.status(400).json({ error: "Unknown mode." });
  } catch (err) {
    const code = err && /^[A-Z_]+$/.test(String(err.code || "")) ? err.code : "SERVER_ERROR";
    log("error", "analyze error", { code });
    if (code === "AI_ANALYSIS_DISABLED") return sendError(res, 503, code, requestId);
    if (code === "AI_UPSTREAM_ERROR" || code === "AI_NOT_CONFIGURED") return sendError(res, 502, code, requestId);
    return sendError(res, 500, "SERVER_ERROR", requestId);
  }
};

const str = (v) => String(v == null ? "" : v).trim().slice(0, 300);
const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.round(Number(v)) : null);
const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));

// Contract row 6: parse returns coarse facts only.
function pickParsed(p = {}) {
  const out = {};
  if (/^[A-Z]{2}$/.test(p.state || "")) out.state = p.state;
  if (/^\d{3}$/.test(p.zip3 || "")) out.zip3 = p.zip3;
  if (/^\d{4}$/.test(String(p.inspectionYear || ""))) out.inspectionYear = Number(p.inspectionYear);
  if (/^\d{4}$/.test(String(p.yearBuilt || ""))) out.yearBuilt = Number(p.yearBuilt);
  if (p.propertyType) out.propertyType = String(p.propertyType).slice(0, 40);
  return out;
}

// Model-free extractor for coarse facts (used always; the only extractor when AI_ANALYSIS_ENABLED is off).
function localCoarseExtract(text) {
  const s = String(text || "").slice(0, 100000);
  const out = {};
  const loc = s.match(/,\s*([A-Za-z .'-]{2,40}),\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?\b/);
  if (loc) { out.state = loc[2]; out.zip3 = loc[3].slice(0, 3); }
  const yb = s.match(/(?:year built|built in|constructed in|year of construction)[:\s]+((?:18|19|20)\d{2})/i);
  if (yb) out.yearBuilt = yb[1];
  const d = s.match(/(?:date of inspection|inspection date|inspected on)[:\s]+([^\n]{6,30})/i);
  if (d) { const n = normalizeDate(d[1].trim().replace(/[.;,]+$/, "")); if (n) out.inspectionYear = n.slice(0, 4); else { const y = d[1].match(/\b(20\d{2})\b/); if (y) out.inspectionYear = y[1]; } }
  const t = s.match(/\b(single[- ]family|townhome|townhouse|condominium|condo|duplex|manufactured home|mobile home)\b/i);
  if (t) out.propertyType = t[1].replace(/\b\w/g, (c) => c.toUpperCase());
  return out;
}

// One-off share token so a party email links straight to the report (bound to the recipient email).
async function createShareToken(SB, SK, reportId, recipientEmail) {
  if (!reportId || !SB || !SK) return null;
  const token = crypto.randomBytes(32).toString("hex");
  const id = crypto.randomUUID();
  try {
    const r = await fetch(`${SB}/rest/v1/report_shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "return=minimal" },
      body: JSON.stringify({
        id, report_id: reportId, expires_at: new Date(Date.now() + 30 * 864e5).toISOString(), accessed: false, created_at: new Date().toISOString(),
        ...writeShareToken(token), ...writeRecipientEmail(id, recipientEmail, "share"),
      }),
    });
    if (!r.ok) { safeLog("error", "report_shares insert failed", { route: ROUTE, status: r.status }); return null; }
    return token;
  } catch (_) { safeLog("error", "createShareToken threw", { route: ROUTE }); return null; }
}

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const safeUrl = (u, fallback) => (/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:[/?#][^\s"'<>]*)?$/.test(String(u || "")) ? String(u) : fallback);

// Party summary email for an APPROVED report. No inspector name, no address, no grade or fraud label
// (Document 4: staff-only; the 0-100 sub-scores are staff-only too, so the email shows none), every interpolated value HTML-escaped.
async function sendPartyEmail({ to, role, body, analysis, reportUrl }) {
  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  const EMAIL_FROM = process.env.EMAIL_FROM;
  const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";
  if (!RESEND_API_KEY || !EMAIL_FROM) { safeLog("error", "sendPartyEmail skipped: email not configured", { route: ROUTE }); return false; }
  // M1: party emails are non-staff; scrub score / grade statements from every free-text part (body, lists,
  // recommendation) and pass the analysis through the non-staff serializer as defense in depth.
  const raw = analysis || {};
  const pub = toPublicAnalysis(raw, {});
  const clean = (t) => (typeof t === "string" ? scrubScoreText(t) : t);
  const a = { ...pub, recommendation: clean(pub.recommendation) };
  body = clean(stripEmailDrafts(String(body || "")));
  const ctaUrl = safeUrl(reportUrl, SITE_URL);
  const nl2br = (s) => esc(s).replace(/\n/g, "<br>");
  const roleLabel = { buyer: "Buyer", seller: "Seller", realtor: "Realtor" }[role] || "Recipient";
  const strengths = Array.isArray(a.strengths) ? a.strengths.filter(Boolean) : [];
  const concerns = Array.isArray(a.concerns) ? a.concerns.filter(Boolean) : [];
  const list = (items) => `<ul style="margin:6px 0 0;padding-left:20px;color:#222;font-size:14px;line-height:1.6;">${items.map((i) => `<li style="margin-bottom:4px;">${esc(i)}</li>`).join("")}</ul>`;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${RESEND_API_KEY}` },
      body: JSON.stringify({
        from: EMAIL_FROM, to, subject: "Your inspection report analysis",
        html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#1a1a1a;">
          <h2 style="margin:0 0 4px;">Inspection Analysis Summary</h2>
          <p style="color:#666;font-size:13px;margin:0 0 18px;">Prepared for the ${esc(roleLabel)}</p>
          <div style="font-size:15px;line-height:1.7;color:#222;margin:0 0 20px;">${nl2br(body || "Please review the inspection analysis.")}</div>
          ${strengths.length ? `<h3 style="font-size:13px;margin:0 0 2px;">Strengths</h3>${list(strengths)}` : ""}
          ${concerns.length ? `<h3 style="font-size:13px;margin:18px 0 2px;">Concerns</h3>${list(concerns)}` : ""}
          ${a.recommendation ? `<h3 style="font-size:13px;margin:18px 0 2px;">Recommendation</h3><p style="margin:6px 0 0;font-size:14px;">${nl2br(a.recommendation)}</p>` : ""}
          <div style="text-align:center;margin:28px 0 8px;"><a href="${esc(ctaUrl)}" style="display:inline-block;background:#C8A84B;color:#0e0e0e;text-decoration:none;font-weight:700;padding:12px 28px;border-radius:8px;">View your inspection report &rarr;</a></div>
          <p style="color:#999;font-size:11px;text-align:center;">You'll be asked to sign in to open it. This is an automated, report-level analysis, not a judgment of any person.</p>
        </div>`,
      }),
    });
    if (!r.ok) { safeLog("error", "party email send failed", { route: ROUTE, status: r.status }); return false; }
    return true;
  } catch (_) { safeLog("error", "party email send threw", { route: ROUTE }); return false; }
}

module.exports.sendPartyEmail = sendPartyEmail;
module.exports.localCoarseExtract = localCoarseExtract;
module.exports.esc = esc;

// ATTOM is a processor; only the address it needs is sent and its response is never logged.
async function attomLookup(address, attomKey) {
  if (!attomKey || !address) return null;

  // ATTOM wants address1 = street, address2 = "City, ST ZIP".
  // Split on the first comma; everything after it becomes address2.
  const parts = String(address).split(",").map(s => s.trim()).filter(Boolean);
  const address1 = parts[0] || String(address);
  const address2 = parts.length > 1 ? parts.slice(1).join(", ") : "";

  const url = `https://api.gateway.attomdata.com/propertyapi/v1.0.0/property/detail`
    + `?address1=${encodeURIComponent(address1)}`
    + `&address2=${encodeURIComponent(address2)}`;

  try {
    const r = await fetch(url, {
      headers: { "Accept": "application/json", "apikey": attomKey },
    });
    const d = await r.json();

    // status.code === 0 means a match was found; property[] holds the records.
    if (!r.ok || d?.status?.code !== 0 || !Array.isArray(d.property) || d.property.length === 0) {
      return null;
    }

    const p = d.property[0];
    const yearBuilt = p?.summary?.yearbuilt ? Number(p.summary.yearbuilt) : null;
    const propertyType = p?.summary?.propclass || p?.summary?.proptype || null;
    const sqft = p?.building?.size?.universalsize || p?.building?.size?.livingsize || null;

    return {
      yearBuilt,
      homeAge: yearBuilt ? new Date().getFullYear() - yearBuilt : null,
      propertyType,
      sqft: sqft ? Number(sqft) : null,
      matchedAddress: p?.address?.oneLine || address,
    };
  } catch {
    return null;
  }
}

// Normalize a free-text date to YYYY-MM-DD, or "" if it can't be parsed
// confidently. Keeps the inspection_date column clean for both AI-extracted
// values and manual entry.
function normalizeDate(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/); // MM/DD/YYYY
  if (m) return `${m[3]}-${m[1].padStart(2,"0")}-${m[2].padStart(2,"0")}`;
  const months = {january:"01",jan:"01",february:"02",feb:"02",march:"03",mar:"03",april:"04",apr:"04",may:"05",june:"06",jun:"06",july:"07",jul:"07",august:"08",aug:"08",september:"09",sept:"09",sep:"09",october:"10",oct:"10",november:"11",nov:"11",december:"12",dec:"12"};
  m = s.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/); // Month DD, YYYY
  if (m) { const mo = months[m[1].toLowerCase()]; if (mo) return `${m[3]}-${mo}-${m[2].padStart(2,"0")}`; }
  return "";
}

// KPI events (fire-and-forget, privacy-safe). Declared at module end; only used at request time.
// report_analyzed is observed from the outside: the exported handler is wrapped, and the event is recorded
// only when analyze (ingest) answers 200 with status "needs_review" (analysis completed and quarantined for
// staff review). Main's ingest/review code above is untouched. Only the public rpt_ id is recorded, plus a
// hashed user ref derived inside server/events.js.
const { startEvent, settleBackground, withTimeout, trackTimeoutMs, loadWaitUntil } = require("../server/events");
const kpiInnerHandler = module.exports;
const KPI_PUBLIC_ID_RX = /^rpt_[A-Za-z0-9_-]{22}$/;
async function kpiUserFor(req) {
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  const m = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || "").match(/^Bearer\s+(\S+)\s*$/i);
  if (!SB || !SK || !m) return null;
  try {
    const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SK, Authorization: `Bearer ${m[1]}` } });
    const u = r.ok ? await r.json() : null;
    if (!u || !u.id) return null;
    let role = null;
    try {
      const pr = await fetch(`${SB}/rest/v1/profiles?id=eq.${encodeURIComponent(u.id)}&select=role`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
      const rows = pr.ok ? await pr.json() : [];
      role = Array.isArray(rows) && rows[0] ? rows[0].role : null;
    } catch (_) {}
    return { id: u.id, role };
  } catch (_) { return null; }
}
module.exports = async function handler(req, res) {
  const mode = req && req.body && req.body.mode;
  if (req.method !== "POST" || mode !== "analyze" || typeof res.json !== "function") return kpiInnerHandler(req, res);
  const origJson = res.json;
  let code = 200;
  const origStatus = typeof res.status === "function" ? res.status : null;
  if (origStatus) res.status = function (c) { code = c; return origStatus.call(this, c); };
  // Per-request: only this request's report_analyzed chain is waited on, never another request's.
  let kpiChain = null;
  let kpiDeferred = false;
  res.json = function (body) {
    try {
      const pub = body && typeof body === "object" ? (body.reportPublicId || body.public_id) : null;
      if (!kpiChain && code === 200 && body && body.status === "needs_review" && body.saved === true && KPI_PUBLIC_ID_RX.test(String(pub || ""))) {
        // Send the response first, then look up the caller (bounded by EVENTS_TRACK_TIMEOUT_MS, so a hanging
        // auth/profile fetch cannot hold anything) and write the event. On Vercel the whole chain goes to
        // waitUntil; otherwise the handler waits for it after the inner handler returns, bounded.
        const sent = origJson.call(this, body);
        const lookupMs = trackTimeoutMs();
        kpiChain = Promise.resolve()
          .then(() => withTimeout(Promise.resolve().then(() => kpiUserFor(req)), lookupMs, null))
          .then((u) => startEvent("report_analyzed", { userId: u && u.id, role: u && u.role, props: { source: "analyze", saved: true, report_public_id: pub } }))
          .catch(() => {});
        if (loadWaitUntil()) {
          kpiDeferred = true;
          settleBackground(kpiChain).catch(() => {});
        }
        return sent;
      }
    } catch (_) {}
    return origJson.call(this, body);
  };
  const result = await kpiInnerHandler(req, res);
  // Fallback (no waitUntil): wait for this request's lookup + write, at most lookup timeout + write timeout.
  if (kpiChain && !kpiDeferred) await settleBackground(kpiChain, 2 * trackTimeoutMs());
  return result;
};
// Keep main's extra exports on the wrapped handler.
for (const k of ["sendPartyEmail", "localCoarseExtract", "esc"]) if (kpiInnerHandler[k]) module.exports[k] = kpiInnerHandler[k];
