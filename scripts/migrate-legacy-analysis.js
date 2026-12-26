#!/usr/bin/env node
// One-time migration for legacy reports whose analysis_data is still the RAW model output and whose
// report_text_excerpt is raw report text (both pre-date the review pipeline). Two separate steps:
//
// MIGRATE (default). Per row, any review_status (pending, approved or rejected), in this order:
//   1. archive  : encrypt {raw analysis_data, raw report_text_excerpt} into the NEW column analysis_archive_enc
//                 (PII_KEK_B64 envelope, AAD inspection_reports:<id>:analysis_archive), then RE-READ the row and verify it
//                 decrypts and matches. analysis_enc is never read or written here (it belongs to the review queue).
//   2. publish  : only after (1) is verified, replace analysis_data with the redacted publishable form (the same shape
//                 review_approve stores: toPublicAnalysis(staff) + redacted party-email drafts), redacted with the vault
//                 identity and required to pass assertPublishable. Then null report_text_excerpt.
//   3. verify   : re-read; analysis_data must equal the publishable form and the excerpt must be null.
//   review_status / reviewed_* / published_at are NEVER written by this step. Nothing is deleted: analysis_data is
//   REPLACED (never nulled). Any failed step (or an unexpected error such as a network failure) skips that row
//   (fail closed, counted); the run continues. A row archived but not yet published resumes on the next run.
//
// APPROVE (--approve), separate and also a dry run by default. Publishes migrated PENDING rows: writes reviewed_by,
//   reviewed_at, published_at, review_status='approved' and one audit_log row per report (audit first; no audit, no
//   publish). analysis_data must equal the redacted form of the decrypted archive (unless --allow-edited, recorded in
//   the audit meta); --approve needs --operator <label> (recorded in the audit meta); --approve --confirm needs --ids. Run it ONLY after staff have READ the redacted text of each report: the gate redacts known identity
//   values from the vault, but bare names that are not in the vault cannot be caught automatically.
//
// Usage:
//   node scripts/migrate-legacy-analysis.js [--ids a,b]                                   # dry run (default)
//   node scripts/migrate-legacy-analysis.js --confirm --env-file <file> [--ids a,b]        # write
//   node scripts/migrate-legacy-analysis.js --approve --reviewed-by <uuid|usr_ref> --operator <label> [--ids a,b]            # dry run
//   node scripts/migrate-legacy-analysis.js --approve --reviewed-by <uuid|usr_ref> --operator <label> --confirm --ids a,b --env-file <file>
//   add --allow-edited only to approve a migrated report whose redacted text staff deliberately edited
// Requires migration 0013 (analysis_archive_enc). Secrets: SUPABASE_URL, SUPABASE_SERVICE_KEY, PII_KEK_B64
// (+ PUBLIC_ID_HMAC_KEY_B64 to resolve a usr_ ref). Never printed. Output is counts only.
// No local backup file is written: analysis_archive_enc IS the encrypted archive (restore = decrypt it and PATCH it back).

const fs = require("fs");
const { encryptField, decryptField, publicId } = require("../server/privacy/crypto");
const { redactDeep, assertPublishable } = require("../server/privacy/redact");
const { toPublicAnalysis } = require("../server/privacy/allowlist");
const { knownIdentity } = require("../server/privacy/views");
const { writeAudit } = require("../server/audit");
const { decryptArchiveAudited } = require("../server/privacy/archiveAccess");

const PAGE = 200;
const MAX_PAGES = 500;
const ARCHIVE_KIND = "legacy_analysis_archive";
const DRAFT_KEYS = ["emailBuyer", "emailSeller", "emailRealtor"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const piiAad = (id) => "inspection_reports:" + id + ":pii";
const archiveAad = (id) => "inspection_reports:" + id + ":analysis_archive";
const IDENT_COLS = "inspector_name,company_name,license_no,property_address,buyer_email,seller_email,realtor_email";
const COLS = "id,public_id,review_status,legal_hold,pii_enc,analysis_data,analysis_archive_enc,analysis_archived_at,report_text_excerpt," + IDENT_COLS;
const OPERATOR_RX = /^[A-Za-z0-9._-]{1,64}$/; // no "@": email-shaped labels are rejected // code-like label; the audit meta is capped at 64 chars
const STAFF_ROLES = ["admin", "dispute_analyst"];

class CliError extends Error { constructor(code, exit = 1) { super(code); this.code = code; this.exit = exit; } }

function parseArgs(argv) {
  const o = { confirm: false, approve: false, ids: null, reviewedBy: null, allowEdited: false, operator: null, reason: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--confirm") o.confirm = true;
    else if (a === "--approve") o.approve = true;
    else if (a === "--env-file") o.envFile = argv[++i];
    else if (a === "--reviewed-by") o.reviewedBy = argv[++i];
    else if (a === "--allow-edited") o.allowEdited = true;
    else if (a === "--operator") { const v = argv[++i]; if (v === undefined || v.startsWith("--")) throw new CliError("MISSING_VALUE_FOR_OPERATOR"); o.operator = String(v); }
    else if (a === "--reason") { const v = argv[++i]; if (v === undefined || v.startsWith("--")) throw new CliError("MISSING_VALUE_FOR_REASON"); o.reason = String(v); }
    else if (a === "--ids") o.ids = String(argv[++i] || "").split(",").map((x) => x.trim()).filter(Boolean);
    else throw new CliError("UNKNOWN_ARGUMENT");
  }
  if (o.ids && !o.ids.length) throw new CliError("IDS_EMPTY");
  if (o.reviewedBy && !o.approve) throw new CliError("REVIEWED_BY_ONLY_WITH_APPROVE");
  if (o.allowEdited && !o.approve) throw new CliError("ALLOW_EDITED_ONLY_WITH_APPROVE");
  if (o.operator !== null && !OPERATOR_RX.test(o.operator)) throw new CliError("OPERATOR_INVALID");
  if (!o.operator) throw new CliError("OPERATOR_REQUIRED"); // every run may decrypt the archive: the operator is audited
  if (o.reason !== null && !OPERATOR_RX.test(o.reason)) throw new CliError("REASON_INVALID");
  if (!o.reason) throw new CliError("REASON_REQUIRED"); // Legal: every archive decrypt records a reason
  if (o.approve && !o.operator) throw new CliError("OPERATOR_REQUIRED");
  // Approving is per report, after each one was read by staff: never approve everything in one unattended run.
  if (o.approve && o.confirm && !o.ids) throw new CliError("IDS_REQUIRED_FOR_APPROVE_CONFIRM");
  return o;
}

function loadEnvFile(file) {
  if (!file) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

const isEmptyJson = (v) => v == null || v === "" || v === "null" || (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0);
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const asEnc = (v) => (typeof v === "string" ? JSON.parse(v) : v);
// Canonical JSON (sorted keys): jsonb does not preserve key order, so compare structurally.
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((kk) => [kk, x[kk]])) : x));
const same = (a, b) => canon(a === undefined ? null : a) === canon(b === undefined ? null : b);

function decryptJson(enc, aad) { return JSON.parse(decryptField(asEnc(enc), aad)); }

// Party emails often carry names in their local part ("dana.doe@..."): same extra needles as api/analyze.js.
const clientNames = (idn) => [idn.buyerEmail, idn.sellerEmail, idn.realtorEmail].filter(Boolean)
  .flatMap((e) => String(e).split("@")[0].split(/[._+-]/)).filter((p) => p.length >= 4);

// Identity = encrypted vault first, then any legacy plaintext column still present (same as api/analyze.js identityOf).
function identityOf(row, vault) {
  return {
    inspectorName: vault.inspectorName || row.inspector_name || "", companyName: vault.companyName || row.company_name || "",
    licenseNo: vault.licenseNo || row.license_no || "", propertyAddress: vault.propertyAddress || row.property_address || "",
    buyerEmail: vault.buyerEmail || row.buyer_email || "", sellerEmail: vault.sellerEmail || row.seller_email || "",
    realtorEmail: vault.realtorEmail || row.realtor_email || "",
  };
}
const knownOf = (row, vault) => { const idn = identityOf(row, vault); return knownIdentity({}, idn).concat(clientNames(idn)); };

// The stored "public form": exactly what review_approve persists (staff keys + redacted party-email drafts), with
// the whole payload redacted against the vault identity because legacy model output was never redacted.
function buildPublishable(raw, known) {
  const base = redactDeep(toPublicAnalysis(raw, { staff: true }), known);
  const drafts = {};
  for (const k of DRAFT_KEYS) if (typeof raw[k] === "string") drafts[k] = redactDeep(raw[k].slice(0, 2000), known);
  return { ...base, ...drafts };
}

function makeDb(SB, SK) {
  const H = { apikey: SK, Authorization: "Bearer " + SK };
  const jsonOf = async (r) => { const t = await r.text(); try { return t ? JSON.parse(t) : null; } catch (_) { return null; } };
  const T = SB + "/rest/v1/inspection_reports";
  return {
    async all(select) {
      const out = [];
      for (let p = 0; p < MAX_PAGES; p++) {
        const r = await fetch(T + "?select=" + select + "&order=id.asc&limit=" + PAGE + "&offset=" + p * PAGE, { headers: H });
        const body = await jsonOf(r);
        if (!r.ok) {
          if (r.status === 400 && /analysis_archive_enc/.test(JSON.stringify(body || ""))) throw new CliError("ARCHIVE_COLUMN_MISSING_APPLY_MIGRATION_0013", 2);
          throw new CliError("DB_READ_FAILED_" + r.status, 2);
        }
        const rows = Array.isArray(body) ? body : [];
        out.push(...rows);
        if (rows.length < PAGE) return out;
      }
      throw new CliError("TOO_MANY_ROWS", 2);
    },
    async one(id, select) {
      const r = await fetch(T + "?id=eq." + encodeURIComponent(id) + "&select=" + select, { headers: H });
      if (!r.ok) return null;
      const body = await jsonOf(r);
      return Array.isArray(body) && body.length === 1 ? body[0] : null;
    },
    // guard is an extra PostgREST filter string (e.g. "&analysis_archive_enc=not.is.null"); returns rows changed.
    async patch(id, patch, guard = "") {
      const r = await fetch(T + "?id=eq." + encodeURIComponent(id) + guard + "&select=id", {
        method: "PATCH", headers: { ...H, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(patch),
      });
      if (!r.ok) return 0;
      const body = await jsonOf(r);
      return Array.isArray(body) ? body.length : 0;
    },
    async profiles(filter) {
      const r = await fetch(SB + "/rest/v1/profiles?select=id,role&" + filter, { headers: H });
      if (!r.ok) throw new CliError("DB_READ_FAILED_" + r.status, 2);
      const body = await jsonOf(r);
      return Array.isArray(body) ? body : [];
    },
    audit: (entry) => writeAudit({ SB, SK }, entry),
  };
}

function connect(db) {
  if (db) return db;
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) throw new CliError("SUPABASE_NOT_CONFIGURED", 2);
  return makeDb(SB, SK);
}
function requireKek() { try { encryptField("probe", "probe"); } catch (_) { throw new CliError("PII_KEK_B64_NOT_CONFIGURED", 2); } }
const isAccessErr = (e) => !!e && typeof e.code === "string" && e.code.startsWith("ARCHIVE_");
// The ONLY way this script decrypts analysis_archive_enc: staff-run script, operator + reason required, audit row first.
const archiveReader = (db, opts) => (row, reason) => decryptArchiveAudited({
  enc: row.analysis_archive_enc, id: row.id, target: row.public_id || row.id,
  caller: { kind: "script", operator: opts.operator }, reason: opts.reason, audit: (entry) => db.audit(entry),
});
const wanted = (opts, row) => !opts.ids || opts.ids.includes(row.id) || (row.public_id && opts.ids.includes(row.public_id));

// ── MIGRATE ───────────────────────────────────────────────────────────────────────────────────────────────────
async function run(opts, { log = (s) => process.stdout.write(s + "\n"), db, gate = assertPublishable } = {}) {
  requireKek();
  db = connect(db);
  const write = !!opts.confirm;
  const S = {
    mode: write ? "confirm" : "dry-run", scanned: 0,
    eligible: 0, would_migrate: 0, migrated: 0, migrated_pending: 0, migrated_approved: 0, migrated_other_status: 0, resumed: 0, already_migrated: 0,
    skipped_legal_hold: 0, skipped_nothing_to_migrate: 0, skipped_already_clean: 0, skipped_archive_unreadable: 0,
    skipped_vault_undecryptable: 0, skipped_no_identity: 0, skipped_archive_mismatch: 0,
    failed_gate: 0, failed_roundtrip: 0, failed_archive_write: 0, failed_archive_verify: 0, failed_publish_write: 0, failed_publish_verify: 0, failed_archive_audit: 0, failed_unexpected: 0,
    excerpts_to_null: 0, excerpts_nulled: 0, failures: 0,
  };
  const fail = (k) => { S[k]++; S.failures++; };

  const decryptArchive = archiveReader(db, opts);
  async function processRow(row) {
    if (row.legal_hold !== false) { S.skipped_legal_hold++; return; }
    // analysis_data must be absent or a JSON object. Anything else (string, array, number) cannot be gated: fail
    // before any write.
    if (row.analysis_data != null && !isObj(row.analysis_data)) { fail("failed_gate"); return; }
    const hasArchive = !isEmptyJson(row.analysis_archive_enc);
    const hasAnalysis = isObj(row.analysis_data);
    const hasExcerpt = row.report_text_excerpt != null && String(row.report_text_excerpt) !== "";
    if (!hasArchive && !hasAnalysis && !hasExcerpt) { S.skipped_nothing_to_migrate++; return; }

    // Identity (needed to redact). No readable vault or no identity values => cannot redact safely => skip.
    let vault;
    try { vault = decryptJson(row.pii_enc, piiAad(row.id)); } catch (_) { S.skipped_vault_undecryptable++; return; }
    if (!isObj(vault)) { S.skipped_vault_undecryptable++; return; }
    const known = knownOf(row, vault);
    if (!known.length) { S.skipped_no_identity++; return; }

    let archive = null;
    if (hasArchive) {
      let a;
      try { a = await decryptArchive(row, "legacy_migration_resume_check"); } catch (e) { if (isAccessErr(e)) { fail("failed_archive_audit"); return; } S.skipped_archive_unreadable++; return; }
      if (!isObj(a) || a.kind !== ARCHIVE_KIND) { S.skipped_archive_unreadable++; return; }
      archive = a;
      const rawNow = hasAnalysis ? row.analysis_data : null;
      const rawArch = isObj(a.analysis_data) ? a.analysis_data : null;
      let pubArch = null;
      try { pubArch = rawArch ? buildPublishable(rawArch, known) : null; } catch (_) { pubArch = null; }
      const publishedAlready = (rawArch ? same(rawNow, pubArch) : rawNow == null) && !hasExcerpt;
      if (publishedAlready) { S.already_migrated++; return; }
      // Resume only if the live row still matches what was archived; otherwise someone changed it: stop.
      if (!(same(rawNow, rawArch) && (!hasExcerpt || same(row.report_text_excerpt, a.report_text_excerpt)))) { S.skipped_archive_mismatch++; return; }
    }

    const raw = hasAnalysis ? row.analysis_data : null;
    // Build + gate in memory first (also in dry run).
    let publishable = null;
    try { publishable = raw ? buildPublishable(raw, known) : null; } catch (_) { fail("failed_gate"); return; }
    // A row whose analysis_data is already the clean publishable form (e.g. approved via review_approve) needs no archive.
    if (!archive && publishable && same(raw, publishable) && !hasExcerpt) { S.skipped_already_clean++; return; }
    S.eligible++;
    try { if (publishable) gate(publishable, known); } catch (_) { fail("failed_gate"); return; }

    const payload = archive || { v: 1, kind: ARCHIVE_KIND, analysis_data: raw, report_text_excerpt: hasExcerpt ? row.report_text_excerpt : null };
    let enc = row.analysis_archive_enc;
    if (!archive) {
      try {
        enc = encryptField(JSON.stringify(payload), archiveAad(row.id));
        if (!same(JSON.parse(decryptField(enc, archiveAad(row.id))), payload)) throw new Error("mismatch");
      } catch (_) { fail("failed_roundtrip"); return; }
    }
    if (hasExcerpt) S.excerpts_to_null++;
    if (!write) { S.would_migrate++; return; }

    // 1. archive (skipped when resuming)
    if (!archive) {
      const guard = row.analysis_archive_enc === null ? "&analysis_archive_enc=is.null" : "";
      const archivedAt = new Date().toISOString(); // per-row migration timestamp (future purge job keys on it)
      if ((await db.patch(row.id, { analysis_archive_enc: enc, analysis_archived_at: archivedAt }, guard + "&legal_hold=eq.false")) !== 1) { fail("failed_archive_write"); return; }
      let back = null;
      try { back = await db.one(row.id, "id,analysis_archive_enc,analysis_archived_at,analysis_data,report_text_excerpt"); } catch (_) { back = null; }
      let ok = false;
      try { ok = !!back && !!back.analysis_archived_at && same(await decryptArchive(back, "legacy_migration_verify"), payload) && same(back.analysis_data, raw) && (!hasExcerpt || same(back.report_text_excerpt, row.report_text_excerpt)); } catch (_) { ok = false; }
      if (!ok) { fail("failed_archive_verify"); return; } // analysis_data untouched
    }

    // 2. publish (only reachable after the archive verified). Never touches review_status.
    const patch = { report_text_excerpt: null };
    if (publishable) patch.analysis_data = publishable;
    if ((await db.patch(row.id, patch, "&analysis_archive_enc=not.is.null&legal_hold=eq.false")) !== 1) { fail("failed_publish_write"); return; }

    // 3. verify
    let back2 = null;
    try { back2 = await db.one(row.id, "id,analysis_data,analysis_archive_enc,report_text_excerpt"); } catch (_) { back2 = null; }
    let ok2 = false;
    try {
      ok2 = !!back2 && back2.report_text_excerpt == null && !isEmptyJson(back2.analysis_archive_enc) &&
        (publishable ? same(back2.analysis_data, publishable) : true);
      if (ok2 && publishable) gate(back2.analysis_data, known);
    } catch (_) { ok2 = false; }
    if (!ok2) { fail("failed_publish_verify"); return; }
    if (archive) S.resumed++;
    S.migrated++;
    if (row.review_status === "pending") S.migrated_pending++; else if (row.review_status === "approved") S.migrated_approved++; else S.migrated_other_status++;
    if (hasExcerpt) S.excerpts_nulled++;
  }

  const rows = await db.all(COLS);
  const todo = rows.filter((r) => wanted(opts, r));
  S.scanned = todo.length;
  for (const row of todo) {
    try { await processRow(row); } catch (_) { fail("failed_unexpected"); } // one bad row (e.g. a network error) never stops the run
  }
  log(JSON.stringify(S));
  return S;
}

// ── APPROVE ───────────────────────────────────────────────────────────────────────────────────────────────────
async function resolveReviewer(db, ref) {
  if (!ref) throw new CliError("REVIEWED_BY_REQUIRED", 2);
  let profile = null;
  if (UUID_RE.test(ref)) {
    profile = (await db.profiles("id=eq." + encodeURIComponent(ref)))[0] || null;
  } else if (/^usr_[A-Za-z0-9_-]{22}$/.test(ref)) {
    if (!process.env.PUBLIC_ID_HMAC_KEY_B64) throw new CliError("PUBLIC_ID_HMAC_KEY_B64_NOT_CONFIGURED", 2);
    const staff = await db.profiles("role=in.(" + STAFF_ROLES.join(",") + ")");
    profile = staff.find((p) => publicId("usr", p.id) === ref) || null;
  } else throw new CliError("REVIEWED_BY_INVALID", 2);
  if (!profile || !UUID_RE.test(String(profile.id)) || !STAFF_ROLES.includes(profile.role)) throw new CliError("REVIEWER_NOT_STAFF", 2);
  return profile.id;
}

async function runApprove(opts, { log = (s) => process.stdout.write(s + "\n"), db, gate = assertPublishable, now = () => new Date() } = {}) {
  requireKek();
  db = connect(db);
  const write = !!opts.confirm;
  if (!opts.operator || !OPERATOR_RX.test(opts.operator)) throw new CliError(opts.operator ? "OPERATOR_INVALID" : "OPERATOR_REQUIRED", 2);
  if (write && !(opts.ids && opts.ids.length)) throw new CliError("IDS_REQUIRED_FOR_APPROVE_CONFIRM", 2);
  const reviewer = await resolveReviewer(db, opts.reviewedBy); // validated in dry run too
  const requestId = "legacy-approve-" + require("crypto").randomBytes(6).toString("hex");
  const S = {
    mode: write ? "approve-confirm" : "approve-dry-run", scanned: 0, eligible: 0, would_approve: 0, approved: 0,
    skipped_not_pending: 0, skipped_legal_hold: 0, skipped_not_migrated: 0, skipped_vault_undecryptable: 0, skipped_no_identity: 0,
    failed_gate: 0, failed_edited: 0, failed_audit: 0, failed_approve_write: 0, failed_approve_verify: 0, failed_archive_audit: 0, failed_unexpected: 0, failures: 0,
  };
  const fail = (k) => { S[k]++; S.failures++; };

  const decryptArchive = archiveReader(db, opts);
  async function processRow(row) {
    if (row.review_status !== "pending") { S.skipped_not_pending++; return; }
    if (row.legal_hold !== false) { S.skipped_legal_hold++; return; }
    // Must have been through the migrate step: verified archive present, excerpt gone, analysis_data an object.
    let archive = null;
    try { archive = isEmptyJson(row.analysis_archive_enc) ? null : await decryptArchive(row, "legacy_migration_approve_check"); } catch (e) { if (isAccessErr(e)) { fail("failed_archive_audit"); return; } archive = null; }
    const hasExcerpt = row.report_text_excerpt != null && String(row.report_text_excerpt) !== "";
    if (!archive || archive.kind !== ARCHIVE_KIND || hasExcerpt || !isObj(row.analysis_data)) { S.skipped_not_migrated++; return; }
    let vault;
    try { vault = decryptJson(row.pii_enc, piiAad(row.id)); } catch (_) { S.skipped_vault_undecryptable++; return; }
    if (!isObj(vault)) { S.skipped_vault_undecryptable++; return; }
    const known = knownOf(row, vault);
    if (!known.length) { S.skipped_no_identity++; return; }
    S.eligible++;
    try { gate(row.analysis_data, known); } catch (_) { fail("failed_gate"); return; }
    // analysis_data must be exactly the redacted form of the archived original. Anything else was edited after the
    // migration and needs the explicit --allow-edited flag (recorded in the audit meta).
    let expected = null;
    try { expected = isObj(archive.analysis_data) ? buildPublishable(archive.analysis_data, known) : null; } catch (_) { expected = null; }
    const unedited = expected ? same(row.analysis_data, expected) : row.analysis_data == null;
    if (!unedited && !opts.allowEdited) { fail("failed_edited"); return; }
    if (!write) { S.would_approve++; return; }

    const target = row.public_id || row.id;
    // Audit FIRST: if the approval cannot be recorded, nothing is published (same rule as review_approve).
    const audited = await db.audit({ actor: reviewer, action: "review_approve", target_type: "report", target_id: target, request_id: requestId, item_count: 1,
      meta: { result: "approved", kind: "legacy_migration", operator: opts.operator, allow_edited: !!opts.allowEdited } });
    if (!audited) { fail("failed_audit"); return; }
    const ts = now().toISOString();
    const n = await db.patch(row.id, { review_status: "approved", reviewed_by: reviewer, reviewed_at: ts, published_at: ts },
      "&review_status=eq.pending&legal_hold=eq.false&analysis_archive_enc=not.is.null");
    if (n !== 1) {
      await db.audit({ actor: reviewer, action: "review_approve_failed", target_type: "report", target_id: target, request_id: requestId, item_count: 0 });
      fail("failed_approve_write"); return;
    }
    let back = null;
    try { back = await db.one(row.id, "id,review_status,reviewed_by,reviewed_at,published_at"); } catch (_) { back = null; }
    if (!back || back.review_status !== "approved" || back.reviewed_by !== reviewer || !back.reviewed_at || !back.published_at) { fail("failed_approve_verify"); return; }
    S.approved++;
  }

  const rows = await db.all(COLS);
  const todo = rows.filter((r) => wanted(opts, r));
  S.scanned = todo.length;
  for (const row of todo) {
    try { await processRow(row); } catch (_) { fail("failed_unexpected"); }
  }
  log(JSON.stringify(S));
  return S;
}

async function main(argv = process.argv.slice(2)) {
  try {
    const o = parseArgs(argv); loadEnvFile(o.envFile);
    const S = o.approve ? await runApprove(o) : await run(o);
    process.exitCode = S.failures ? 4 : 0;
  } catch (e) {
    const code = e instanceof CliError ? e.code : "UNEXPECTED_ERROR";
    process.stderr.write(JSON.stringify({ error: code }) + "\n");
    process.exitCode = e instanceof CliError ? e.exit : 1;
  }
}

module.exports = { OPERATOR_RX, parseArgs, run, runApprove, buildPublishable, knownOf, CliError, ARCHIVE_KIND };
if (require.main === module) main();
