#!/usr/bin/env node
// Staff-run consumer deletion-request processor (NOT an HTTP endpoint; run it from a secured shell).
//
// Given a requester's email or user id, it irreversibly DE-IDENTIFIES the requester's personal data inside
// inspection reports and disputes while KEEPING the de-identified findings (scores, redacted analysis, coarse
// state / zip3 / year built). Reports are never deleted. Records under a legal hold are refused (skipped).
//
// Usage (dry-run is the default; it only prints counts):
//   node scripts/process-deletion-request.js --email requester@example.test --operator <label>
//   node scripts/process-deletion-request.js --user-id <uuid> --operator <label>
//   node scripts/process-deletion-request.js --email ... --request-ref DSR-2026-0007 --execute --operator <label>
//   --operator <label> is REQUIRED on every run (archive decrypts are audited with it).
//
// Flags:
//   --email <addr> | --user-id <uuid>   who the request is for (one required; both allowed)
//   --request-ref <code>                ticket/matter code recorded in the audit log (required with --execute; no PII)
//   --execute                           actually write. Without it nothing is changed (dry-run).
//   --scope requester (default)         remove the requester's matching party emails, the property address and exact
//                                       inspection date, report excerpt text, city/county/metro; keep the inspector's
//                                       professional identity and other parties' data.
//   --scope all-identity                also clear the whole identity vault (inspector, company, license, every party).
//   --delete-photos                     also delete the stored photo objects of the matched reports (default: keep).
//   --unlink-user                       also null submitted_by / filed_by so the record no longer points at the account.
//   --env-file <path>                   optional KEY=VALUE file for SUPABASE_URL, SUPABASE_SERVICE_KEY, PII_KEK_B64 (never printed).
//
// What it changes (only rows that are NOT legal_hold):
//   inspection_reports: pii_enc (re-encrypted without the removed fields, or null), legacy plaintext columns,
//     report_text_excerpt, city/county/metro, analysis_data + analysis_enc + analysis_archive_enc (re-redacted with the removed values),
//     report_photos objects (optional).
//   disputes: filed_by_email/filed_by_name/property_address (+ pii_enc), reason + resolution_note re-redacted.
//   report_shares: shares addressed to the requester are closed (recipient replaced, expired).
//   email_sends / correction_requests: requester's email and free text replaced.
// It does NOT delete the requester's account/profile (separate process) and writes NO backup of the removed values:
// the change is irreversible by design (Supabase point-in-time backups age out on their own schedule).
// Audit: one audit_log row per changed record (action/target id/count/ticket code only) + one summary row.
// Output: counts only. It never prints emails, names, addresses, ids of people, keys or ciphertext.
// Requires migration 0008 (legal_hold). If the legal_hold column is missing it REFUSES to run.

const fs = require("fs");
const { encryptField, decryptField, blindIndex } = require("../server/privacy/crypto");
const { assertPublishable } = require("../server/privacy/redact");
const atRest = require("../server/privacy/atRest");
const { redactDeep } = require("../server/privacy/redact");
const { writeAudit } = require("../server/audit");
const { decryptArchiveAudited } = require("../server/privacy/archiveAccess");
const { photoPaths } = require("../server/retention");

const PAGE = 200;
const MAX_PAGES = 500;
const REMOVED_EMAIL = "removed@deleted.invalid";
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RX = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const REF_RX = /^[A-Za-z0-9_-]{3,40}$/;
const PARTY_KEYS = ["buyerEmail", "sellerEmail", "realtorEmail"];
const reportAad = (id) => `inspection_reports:${id}:pii`;
const analysisArchiveAad = (id) => 'inspection_reports:' + id + ':analysis_archive';
const analysisAad = (id) => `inspection_reports:${id}:analysis`;
const disputeAad = (id) => `disputes:${id}:pii`;

class CliError extends Error { constructor(code, exit = 1) { super(code); this.code = code; this.exit = exit; } }

function parseArgs(argv) {
  const o = { scope: "requester", execute: false, deletePhotos: false, unlinkUser: false, operator: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined || v.startsWith("--")) throw new CliError("MISSING_VALUE_FOR_" + a.slice(2).toUpperCase().replace(/-/g, "_")); return v; };
    if (a === "--email") o.email = val().trim().toLowerCase();
    else if (a === "--user-id") o.userId = val().trim().toLowerCase();
    else if (a === "--request-ref") o.requestRef = val().trim();
    else if (a === "--scope") o.scope = val();
    else if (a === "--env-file") o.envFile = val();
    else if (a === "--execute") o.execute = true;
    else if (a === "--delete-photos") o.deletePhotos = true;
    else if (a === "--unlink-user") o.unlinkUser = true;
    else if (a === "--operator") o.operator = val();
    else throw new CliError("UNKNOWN_ARGUMENT");
  }
  if (!o.email && !o.userId) throw new CliError("REQUESTER_REQUIRED");
  if (o.email && (!EMAIL_RX.test(o.email))) throw new CliError("INVALID_EMAIL");
  if (o.userId && !UUID_RX.test(o.userId)) throw new CliError("INVALID_USER_ID");
  if (o.scope !== "requester" && o.scope !== "all-identity") throw new CliError("INVALID_SCOPE");
  if (o.operator === null) throw new CliError("OPERATOR_REQUIRED"); // --operator <label> is required on every run (archive decrypts are audited with it)
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(o.operator)) throw new CliError("OPERATOR_INVALID"); // no "@": email-shaped labels are rejected
  if (o.requestRef && !REF_RX.test(o.requestRef)) throw new CliError("INVALID_REQUEST_REF");
  if (o.execute && !o.requestRef) throw new CliError("REQUEST_REF_REQUIRED_FOR_EXECUTE");
  return o;
}

function loadEnvFile(file) {
  if (!file) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

function makeDb(SB, SK) {
  const H = { apikey: SK, Authorization: `Bearer ${SK}` };
  const jsonOf = async (r) => { const t = await r.text(); try { return t ? JSON.parse(t) : null; } catch (_) { return null; } };
  return {
    async get(pathAndQuery) {
      const r = await fetch(`${SB}/rest/v1/${pathAndQuery}`, { headers: H });
      const body = await jsonOf(r);
      if (!r.ok) {
        const msg = JSON.stringify(body || "");
        if (/analysis_archive_enc/.test(msg) && !/legal_hold/.test(msg)) throw new CliError("ARCHIVE_COLUMN_MISSING", 2); // migration 0013 not applied
        if (/legal_hold/.test(msg) || (body && body.code === "42703" && /legal_hold/.test(pathAndQuery))) throw new CliError("LEGAL_HOLD_COLUMN_MISSING_APPLY_MIGRATION_0008", 2);
        throw new CliError("DB_READ_FAILED_" + r.status, 2);
      }
      return Array.isArray(body) ? body : [];
    },
    // Returns the number of rows changed.
    async patch(pathAndQuery, patch) {
      const r = await fetch(`${SB}/rest/v1/${pathAndQuery}${pathAndQuery.includes("?") ? "&" : "?"}select=id`, { method: "PATCH", headers: { ...H, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(patch) });
      if (!r.ok) return -1;
      const body = await jsonOf(r);
      return Array.isArray(body) ? body.length : 0;
    },
    async removeObjects(bucket, paths) {
      if (!paths.length) return 0;
      const r = await fetch(`${SB}/storage/v1/object/${encodeURIComponent(bucket)}`, { method: "DELETE", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: paths }) });
      if (!r.ok) return -1;
      const d = await jsonOf(r);
      return Array.isArray(d) ? d.length : 0;
    },
    async all(table, select, extra = "") {
      const out = [];
      for (let p = 0; p < MAX_PAGES; p++) {
        const rows = await this.get(`${table}?select=${select}${extra}&order=id.asc&limit=${PAGE}&offset=${p * PAGE}`);
        out.push(...rows);
        if (rows.length < PAGE) return out;
      }
      throw new CliError("TOO_MANY_ROWS", 2);
    },
  };
}

const parseVault = (enc, aad) => {
  if (!enc) return { ok: true, vault: {} };
  try { return { ok: true, vault: JSON.parse(decryptField(typeof enc === "string" ? JSON.parse(enc) : enc, aad)) || {} }; }
  catch (_) { return { ok: false, vault: {} }; }
};
const lc = (v) => String(v || "").trim().toLowerCase();
const nonEmpty = (o) => Object.values(o).some((v) => v !== null && v !== undefined && v !== "");
const likeEscape = (s) => s.replace(/[\\%_*]/g, "\\$&");

async function run(opts, { log = (s) => process.stdout.write(s + "\n"), now = new Date() } = {}) {
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) throw new CliError("SUPABASE_NOT_CONFIGURED", 2);
  try { encryptField("probe", "probe"); } catch (_) { throw new CliError("PII_KEK_B64_NOT_CONFIGURED", 2); }
  const BUCKET = process.env.INSPECTION_PHOTO_BUCKET || "inspection-photos";
  const db = makeDb(SB, SK);
  const dry = !opts.execute;
  const runId = `dsr-${now.getTime().toString(36)}`;
  const S = {
    mode: dry ? "dry-run" : "execute", scope: opts.scope, requester_profile_found: false,
    reports_scanned: 0, reports_matched: 0, reports_skipped_legal_hold: 0, reports_skipped_undecryptable: 0, vaults_unreadable: 0, reports_skipped_unreadable_archive: 0, archives_handled: 0, archives_deferred_legal_hold: 0, archives_deferred_unreadable: 0, archive_audit_failures: 0, archives_overdue: 0, reports_deidentified: 0,
    disputes_matched: 0, disputes_skipped_legal_hold: 0, disputes_deidentified: 0,
    shares_closed: 0, email_sends_scrubbed: 0, correction_requests_scrubbed: 0, photo_objects_deleted: 0,
    failures: 0, audit_failures: 0,
  };

  // ── Resolve the requester (profiles hold email + display name; used only in memory) ──
  let userId = opts.userId || null;
  const emails = new Set(opts.email ? [opts.email] : []);
  const names = new Set();
  let profiles = [];
  if (userId) profiles = await db.get(`profiles?id=eq.${userId}&select=id,email,name&limit=1`);
  else profiles = (await db.get(`profiles?email=ilike.${encodeURIComponent(likeEscape(opts.email))}&select=id,email,name&limit=5`)).filter((p) => lc(p.email) === opts.email);
  if (opts.email && opts.userId) {
    // Both identifiers were given: they must name the same account, or we refuse (no writes).
    if (profiles.length !== 1 || lc(profiles[0].email) !== opts.email || String(profiles[0].id) !== opts.userId) {
      throw new CliError("REQUESTER_MISMATCH", 2);
    }
  }
  if (profiles.length === 1) {
    S.requester_profile_found = true; userId = userId || profiles[0].id;
    if (profiles[0].email) emails.add(lc(profiles[0].email));
    if (profiles[0].name) names.add(String(profiles[0].name));
  } else if (profiles.length > 1) throw new CliError("AMBIGUOUS_REQUESTER", 2);

  const archiveHandledRows = new Set();
  const skippedArchiveIds = [];
  // Raw audit writer (returns ok). Used for archive decrypt audits, which are written in dry runs too (a decrypt is an access).
  const auditWrite = (entry) => writeAudit({ SB, SK }, { ...entry, request_id: runId });
  // Record that archive handling was deferred for a report (execute only). Best effort: a failed audit is counted.
  // Written ONCE per report: if a deferral row for the report already exists, nothing is added (the overdue clock
  // starts at the first deferral anyway). If the lookup fails, the row is written (never lose a deferral).
  let deferredSeen = null;
  const deferArchive = async (row, why) => {
    const target = row.public_id || row.id;
    if (deferredSeen === null) {
      try {
        const prev = await db.get("audit_log?action=eq.deletion_request_archive_deferred&select=target_id&limit=5000");
        deferredSeen = new Set((Array.isArray(prev) ? prev : []).map((d) => d.target_id));
      } catch (_) { deferredSeen = false; }
    }
    if (deferredSeen && (deferredSeen.has(target) || deferredSeen.has(row.id) || (row.public_id && deferredSeen.has(row.public_id)))) return;
    if (deferredSeen) deferredSeen.add(target);
    const ok = await auditWrite({ actor: null, action: "deletion_request_archive_deferred", target_type: "report", target_id: row.public_id || row.id, item_count: 1,
      meta: { kind: "consumer_deletion_request", reason_code: why, operator: opts.operator || "unknown", run_id: runId } });
    if (!ok) S.audit_failures++;
  };

  const audit = async (action, target_type, target_id, item_count) => {
    if (dry) return;
    const ok = await writeAudit({ SB, SK }, { actor: null, action, target_type, target_id, request_id: runId, item_count, meta: { kind: "consumer_deletion_request", reason_code: opts.requestRef, level: opts.scope, run_id: runId } });
    if (!ok) S.audit_failures++;
  };

  // ── Reports ──
  const REPORT_COLS = "id,public_id,submitted_by,pii_enc,buyer_email,seller_email,realtor_email,inspector_name,company_name,license_no,property_address,inspection_date,report_text_excerpt,analysis_data,analysis_enc,report_photos,city,county,metro,license_hash,legal_hold";
  // analysis_data_enc / report_text_excerpt_enc exist only after migration 0006; without them no such ciphertext exists.
  const AT_REST_COLS = ",analysis_data_enc,report_text_excerpt_enc";
  // analysis_archive_enc exists only after migration 0013; without the column no archive can exist, so fall back.
  let reports;
  const ARCHIVE_COLS = ",analysis_archive_enc,analysis_archived_at,analysis_archive_handled_at";
  const tryAll = async (cols) => {
    try { return { rows: await db.all("inspection_reports", cols) }; }
    catch (e) {
      if (e instanceof CliError && (e.code === "ARCHIVE_COLUMN_MISSING" || e.code === "DB_READ_FAILED_400")) return { missing: true };
      throw e;
    }
  };
  let got = await tryAll(REPORT_COLS + ARCHIVE_COLS + AT_REST_COLS);
  if (got.missing) got = await tryAll(REPORT_COLS + ARCHIVE_COLS);
  if (got.missing) got = await tryAll(REPORT_COLS + AT_REST_COLS);
  if (got.missing) got = { rows: await db.all("inspection_reports", REPORT_COLS) };
  reports = got.rows;
  S.reports_scanned = reports.length;
  const heldIds = new Set();            // report ids (uuid + public_id) that must not be touched
  const processedIds = new Set();       // report ids de-identified (or that would be)
  const allIdentity = opts.scope === "all-identity";

  for (const row of reports) {
    if (row.legal_hold !== false) { heldIds.add(row.id); if (row.public_id) heldIds.add(row.public_id); }
  }
  for (const row of reports) {
    const pv = parseVault(row.pii_enc, reportAad(row.id));
    if (!pv.ok) S.vaults_unreadable++;
    const isSubmitter = !!userId && row.submitted_by === userId;
    const partyHit = (k, legacyCol) => emails.has(lc(pv.vault[k])) || emails.has(lc(row[legacyCol]));
    const parties = { buyerEmail: partyHit("buyerEmail", "buyer_email"), sellerEmail: partyHit("sellerEmail", "seller_email"), realtorEmail: partyHit("realtorEmail", "realtor_email") };
    const matched = isSubmitter || Object.values(parties).some(Boolean);
    if (!matched) continue;
    S.reports_matched++;
    if (row.legal_hold !== false) {
      S.reports_skipped_legal_hold++;
      // Legal item 3: a hold defers the archive handling. Record the deferral (once per report) so the 45-day clock is visible.
      if (row.analysis_archive_enc) {
        S.archives_deferred_legal_hold++;
        if (!dry) await deferArchive(row, "legal_hold");
      }
      continue;
    }
    if (!pv.ok) { S.reports_skipped_undecryptable++; if (row.analysis_archive_enc) { S.archives_deferred_unreadable++; if (!dry) await deferArchive(row, "vault_unreadable"); } continue; } // fail closed: cannot safely rewrite an unreadable vault
    processedIds.add(row.id); if (row.public_id) processedIds.add(row.public_id);

    // Values being removed (kept in memory only) feed the re-redaction of the findings text.
    const known = [...emails, ...names];
    const v = { ...pv.vault };
    const removeKey = (k) => { if (v[k]) known.push(String(v[k])); delete v[k]; };
    const patch = { report_text_excerpt: null, city: null, county: null, metro: null, property_address: null, inspection_date: null };
    if ("report_text_excerpt_enc" in row) patch.report_text_excerpt_enc = null; // at-rest copy of the excerpt goes too
    if (row.property_address) known.push(row.property_address);
    ["propertyAddress", "inspectionDate"].forEach(removeKey);
    const legacy = { buyerEmail: "buyer_email", sellerEmail: "seller_email", realtorEmail: "realtor_email" };
    for (const k of PARTY_KEYS) if (allIdentity || parties[k]) { removeKey(k); if (row[legacy[k]]) known.push(row[legacy[k]]); patch[legacy[k]] = null; }
    if (allIdentity) {
      for (const k of ["inspectorName", "companyName", "licenseNo"]) removeKey(k);
      for (const c of ["inspector_name", "company_name", "license_no"]) { if (row[c]) known.push(row[c]); patch[c] = null; }
      patch.license_hash = null;
      for (const k of Object.keys(v)) delete v[k];
    }
    // Local parts of removed emails often carry a name ("dana.doe@..."): scrub them from the findings too.
    for (const e of [...known]) if (String(e).includes("@")) known.push(...String(e).split("@")[0].split(/[._+-]/).filter((p) => p.length >= 4));
    patch.pii_enc = nonEmpty(v) ? encryptField(JSON.stringify(v), reportAad(row.id)) : null;

    if (row.analysis_data) { const red = redactDeep(row.analysis_data, known); if (JSON.stringify(red) !== JSON.stringify(row.analysis_data)) patch.analysis_data = red; }
    // At-rest copy of the published analysis (migration 0006). hydrateReportSecrets prefers it over analysis_data, so it
    // must be re-redacted with the same rules and re-encrypted, or the deleted PII would resurface on read.
    // Unreadable ciphertext, or redacted output that still fails the publish gate: skip the report (fail closed).
    if (row.analysis_data_enc) {
      let plain;
      try {
        const enc = typeof row.analysis_data_enc === "string" ? JSON.parse(row.analysis_data_enc) : row.analysis_data_enc;
        plain = JSON.parse(decryptField(enc, atRest.analysisAad(row.id)));
      } catch (_) { plain = undefined; }
      let red;
      if (plain !== undefined) { try { red = redactDeep(plain, known); assertPublishable(red, known); } catch (_) { red = undefined; } }
      if (plain === undefined || red === undefined) {
        S.reports_skipped_undecryptable++;
        processedIds.delete(row.id); if (row.public_id) processedIds.delete(row.public_id); continue;
      }
      patch.analysis_data_enc = encryptField(JSON.stringify(red), atRest.analysisAad(row.id));
    }
    if (row.analysis_enc) {
      const a = parseVault(row.analysis_enc, analysisAad(row.id));
      if (!a.ok) { S.reports_skipped_undecryptable++; if (row.analysis_archive_enc) { S.archives_deferred_unreadable++; if (!dry) await deferArchive(row, "analysis_unreadable"); } processedIds.delete(row.id); if (row.public_id) processedIds.delete(row.public_id); continue; }
      patch.analysis_enc = encryptField(JSON.stringify(redactDeep(a.vault, known)), analysisAad(row.id));
    }
    // Legacy raw-data archive (migrate-legacy-analysis.js): same treatment as analysis_enc. Unreadable => skip the report
    // (counted apart, and the process exits non-zero so the skip cannot go unnoticed).
    if (row.analysis_archive_enc) {
      // Legal item 4: audited decrypt (operator + reason = ticket code). Audit failure => skip the report, nothing written.
      let arc;
      try { arc = { ok: true, vault: await decryptArchiveAudited({ enc: row.analysis_archive_enc, id: row.id, target: row.public_id || row.id, caller: { kind: "script", operator: opts.operator }, reason: opts.requestRef || "dry_run", audit: auditWrite }) }; }
      catch (e) { arc = { ok: false, access: !!e && typeof e.code === "string" && e.code.startsWith("ARCHIVE_") }; }
      if (!arc.ok) {
        if (arc.access) { S.archive_audit_failures++; S.failures++; }
        else { S.reports_skipped_unreadable_archive++; skippedArchiveIds.push(row.public_id || null); if (!dry) await deferArchive(row, "archive_unreadable"); }
        processedIds.delete(row.id); if (row.public_id) processedIds.delete(row.public_id); continue;
      }
      patch.analysis_archive_enc = encryptField(JSON.stringify(redactDeep(arc.vault, known)), analysisArchiveAad(row.id));
      patch.analysis_archive_handled_at = now.toISOString(); // Legal item 3: record when the archive was handled
      archiveHandledRows.add(row.id);
    }
    if (opts.unlinkUser && isSubmitter) patch.submitted_by = null;
    const photos = opts.deletePhotos ? photoPaths(row.report_photos, BUCKET) : [];

    if (dry) { S.reports_deidentified++; if (archiveHandledRows.has(row.id)) S.archives_handled++; S.photo_objects_deleted += photos.length; continue; }
    if (photos.length) {
      const n = await db.removeObjects(BUCKET, photos);
      if (n < 0) { S.failures++; continue; }
      S.photo_objects_deleted += n; patch.report_photos = [];
    }
    let n = await db.patch(`inspection_reports?id=eq.${encodeURIComponent(row.id)}&legal_hold=eq.false`, patch);
    if (n < 0 && patch.submitted_by === null) { delete patch.submitted_by; n = await db.patch(`inspection_reports?id=eq.${encodeURIComponent(row.id)}&legal_hold=eq.false`, patch); } // NOT NULL on submitted_by: retry without unlink
    if (n !== 1) { S.failures++; continue; }
    S.reports_deidentified++;
    if (archiveHandledRows.has(row.id)) S.archives_handled++;
    await audit("deletion_request_deidentify_report", "report", row.public_id || row.id, Object.keys(patch).length);
  }

  // ── Disputes ──
  const DISPUTE_COLS = "id,report_id,filed_by,filed_by_email,filed_by_name,inspector_name,property_address,reason,resolution_note,pii_enc,legal_hold";
  const disputes = await db.all("disputes", DISPUTE_COLS);
  for (const d of disputes) {
    const pv = parseVault(d.pii_enc, disputeAad(d.id));
    const filer = (!!userId && d.filed_by === userId) || emails.has(lc(d.filed_by_email)) || emails.has(lc(pv.vault.filedByEmail));
    const aboutProcessed = !!d.report_id && processedIds.has(d.report_id);
    const aboutHeld = !!d.report_id && heldIds.has(d.report_id);
    if (!filer && !aboutProcessed) continue;
    S.disputes_matched++;
    if (d.legal_hold !== false || aboutHeld) { S.disputes_skipped_legal_hold++; continue; }
    if (!pv.ok) { S.failures++; continue; }
    const v = { ...pv.vault };
    const known = [...emails, ...names];
    const take = (k) => { if (v[k]) known.push(String(v[k])); delete v[k]; };
    const patch = { property_address: null };
    if (d.property_address) known.push(d.property_address);
    take("propertyAddress");
    if (filer) {
      take("filedByEmail"); take("filedByName"); patch.filed_by_email = null; patch.filed_by_name = null;
      if (d.filed_by_email) known.push(d.filed_by_email);
      if (d.filed_by_name) known.push(d.filed_by_name);
      if (opts.unlinkUser && d.filed_by === userId) patch.filed_by = null;
    }
    if (allIdentity) { take("inspectorName"); if (d.inspector_name) known.push(d.inspector_name); patch.inspector_name = null; }
    for (const e of [...known]) if (String(e).includes("@")) known.push(...String(e).split("@")[0].split(/[._+-]/).filter((p) => p.length >= 4));
    patch.pii_enc = nonEmpty(v) ? encryptField(JSON.stringify(v), disputeAad(d.id)) : null;
    for (const c of ["reason", "resolution_note"]) if (d[c]) { const r = redactDeep(d[c], known); if (r !== d[c]) patch[c] = r; }
    if (dry) { S.disputes_deidentified++; continue; }
    let n = await db.patch(`disputes?id=eq.${encodeURIComponent(d.id)}&legal_hold=eq.false`, patch);
    if (n < 0 && "filed_by" in patch) { delete patch.filed_by; n = await db.patch(`disputes?id=eq.${encodeURIComponent(d.id)}&legal_hold=eq.false`, patch); }
    if (n !== 1) { S.failures++; continue; }
    S.disputes_deidentified++;
    await audit("deletion_request_deidentify_dispute", "dispute", d.id, Object.keys(patch).length);
  }

  // ── Linked records: shares, email log, correction requests ──
  const held = (rid) => !!rid && heldIds.has(rid);
  const nowIso = now.toISOString();
  // Rows addressed to the requester's email(s). ilike is only a pre-filter; equality is re-checked in JS.
  const closeSet = async (table, col, fetchCols, patchFor, counterKey, action) => {
    const seen = new Set();
    for (const e of emails) {
      let rows;
      try { rows = await db.all(table, fetchCols, `&${col}=ilike.${encodeURIComponent(likeEscape(e))}`); }
      catch (err) { if (err instanceof CliError) throw err; S.failures++; continue; }
      for (const r of rows) {
        if (seen.has(r.id) || lc(r[col]) !== e) continue;
        seen.add(r.id);
        if (held(r.report_id)) continue; // linked report is under legal hold
        if (dry) { S[counterKey]++; continue; }
        const n = await db.patch(`${table}?id=eq.${encodeURIComponent(r.id)}`, patchFor(r));
        if (n !== 1) { S.failures++; continue; }
        S[counterKey]++;
        await audit(action, table, r.id, 1);
      }
    }
  };
  // Shares addressed to the requester. Three ways a share can carry the address:
  //   a) legacy plaintext recipient_email,
  //   b) recipient_email_hash (blind index written with new encrypted shares),
  //   c) recipient_email_enc only (no plaintext, no hash): scan + decrypt.
  // Every matched share is closed the same way, and every copy of the address is cleared.
  {
    const SHARE_BASE = "id,report_id,recipient_email";
    let shares = null; let encCols = true;
    try { shares = await db.all("report_shares", SHARE_BASE + ",recipient_email_enc,recipient_email_hash"); }
    catch (e) { if (e instanceof CliError && e.code === "DB_READ_FAILED_400") encCols = false; else throw e; }
    if (shares === null) shares = await db.all("report_shares", SHARE_BASE);
    const hashes = new Set();
    if (encCols) { try { for (const e of emails) hashes.add(blindIndex(e)); } catch (_) { /* no blind-index key: fall back to decrypt scan */ } }
    const seen = new Set();
    for (const r of shares) {
      if (seen.has(r.id)) continue;
      let match = emails.has(lc(r.recipient_email));
      if (!match && r.recipient_email_hash && hashes.has(String(r.recipient_email_hash))) match = true;
      if (!match && !r.recipient_email && (!r.recipient_email_hash || hashes.size === 0) && r.recipient_email_enc) {
        const addr = atRest.readRecipientEmail({ id: r.id, recipient_email_enc: r.recipient_email_enc, recipient_email: null }, "share");
        if (!addr) { S.failures++; continue; } // unreadable ciphertext: cannot rule it out, surface as failure
        match = emails.has(lc(addr));
      }
      if (!match) continue;
      seen.add(r.id);
      if (held(r.report_id)) continue; // linked report is under legal hold
      if (dry) { S.shares_closed++; continue; }
      const patch = { recipient_email: REMOVED_EMAIL, expires_at: nowIso };
      if (encCols) { patch.recipient_email_enc = null; patch.recipient_email_hash = null; }
      const n = await db.patch("report_shares?id=eq." + encodeURIComponent(r.id), patch);
      if (n !== 1) { S.failures++; continue; }
      S.shares_closed++;
      await audit("deletion_request_close_share", "report_shares", r.id, 1);
    }
  }
  // email_sends rows addressed to the requester. The address can be:
  //   a) legacy plaintext recipient_email,
  //   b) recipient_email_enc only (recipient_email null after the at-rest backfill): scan + decrypt
  //      (AAD email_sends:<id>:recipient_email).
  // Every matched row has every copy of the address cleared. An unreadable ciphertext cannot be ruled out,
  // so it is counted in failures (non-zero exit).
  {
    const SEND_BASE = "id,report_id,recipient_email,subject";
    let sends = null; let sendEncCols = true;
    try { sends = await db.all("email_sends", SEND_BASE + ",recipient_email_enc"); }
    catch (e) { if (e instanceof CliError && e.code === "DB_READ_FAILED_400") sendEncCols = false; else throw e; }
    if (sends === null) sends = await db.all("email_sends", SEND_BASE);
    const seen = new Set();
    for (const r of sends) {
      if (seen.has(r.id)) continue;
      let match = emails.has(lc(r.recipient_email));
      if (r.recipient_email_enc) {
        const addr = atRest.readRecipientEmail({ id: r.id, recipient_email_enc: r.recipient_email_enc, recipient_email: null }, "send");
        if (!addr) { if (!match) S.failures++; } // unreadable ciphertext: surface as failure unless already matched by plaintext
        else if (emails.has(lc(addr))) match = true;
      }
      if (!match) continue;
      seen.add(r.id);
      if (held(r.report_id)) continue; // linked report is under legal hold
      if (dry) { S.email_sends_scrubbed++; continue; }
      const patch = { recipient_email: REMOVED_EMAIL, subject: "[removed]" };
      if (sendEncCols) patch.recipient_email_enc = null;
      const n = await db.patch("email_sends?id=eq." + encodeURIComponent(r.id), patch);
      if (n !== 1) { S.failures++; continue; }
      S.email_sends_scrubbed++;
      await audit("deletion_request_scrub_email_log", "email_sends", r.id, 1);
    }
  }
  await closeSet("correction_requests", "submitter_email", "id,report_id,submitter_email,reason",
    (r) => ({ submitter_email: REMOVED_EMAIL, reason: r.reason ? redactDeep(r.reason, [...emails, ...names]) : r.reason }), "correction_requests_scrubbed", "deletion_request_scrub_correction");

  // Legal item 3: archives whose handling was deferred (legal hold, unreadable) and is still not done after 45 days.
  try {
    const deferred = await db.get("audit_log?action=eq.deletion_request_archive_deferred&select=target_id,at&order=at.asc&limit=5000");
    const first = new Map();
    for (const d of Array.isArray(deferred) ? deferred : []) if (!first.has(d.target_id)) first.set(d.target_id, Date.parse(d.at));
    const cutoff = now.getTime() - 45 * 864e5;
    for (const row of reports) {
      const t = first.has(row.public_id) ? first.get(row.public_id) : first.get(row.id);
      if (t === undefined || !row.analysis_archive_enc || row.analysis_archive_handled_at || archiveHandledRows.has(row.id)) continue;
      if (t < cutoff) S.archives_overdue++;
    }
  } catch (_) { S.archives_overdue = -1; } // could not check: surfaced as non-zero exit

  if (!dry) await audit("deletion_request_executed", "job", "consumer-deletion-request", S.reports_deidentified + S.disputes_deidentified + S.shares_closed + S.email_sends_scrubbed + S.correction_requests_scrubbed);
  S.skipped_unreadable_archive_report_ids = skippedArchiveIds.filter(Boolean); // pseudonymous rpt_ ids only
  log(JSON.stringify(S));
  return S;
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try { opts = parseArgs(argv); loadEnvFile(opts.envFile); const S = await run(opts); process.exitCode = S.reports_skipped_unreadable_archive ? 5 : S.failures ? 4 : S.reports_skipped_undecryptable ? 7 : S.audit_failures ? 3 : (S.archives_overdue !== 0 ? 6 : 0); } // exit 5 (unreadable archive) takes precedence; exit 7 = report skipped because its encrypted data was undecryptable
  catch (e) {
    const code = e instanceof CliError ? e.code : "UNEXPECTED_ERROR"; // never echo upstream/error text (could contain PII)
    process.stderr.write(JSON.stringify({ error: code }) + "\n");
    process.exitCode = e instanceof CliError ? e.exit : 1;
  }
}

module.exports = { parseArgs, run, main, CliError };
if (require.main === module) main();
