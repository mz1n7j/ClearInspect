#!/usr/bin/env node
// One-time migration for legacy approved reports whose analysis_data is still the RAW model output and whose
// report_text_excerpt is raw report text (both pre-date the review pipeline). Per row, in this order:
//   1. archive  : encrypt {raw analysis_data, raw report_text_excerpt} into analysis_enc (PII_KEK_B64 envelope,
//                 AAD inspection_reports:<id>:analysis), then RE-READ the row and verify it decrypts and matches.
//   2. publish  : only after (1) is verified, replace analysis_data with the redacted publishable form (the same
//                 shape review_approve stores: toPublicAnalysis(staff) + redacted party-email drafts), redacted with the
//                 vault identity, and required to pass assertPublishable. Then null report_text_excerpt.
//   3. verify   : re-read; analysis_data must equal the publishable form and the excerpt must be null.
// Any failed step skips that row (fail closed). A row that archived but failed to publish is resumed on the next run.
// Nothing is ever deleted: analysis_data is REPLACED (never nulled; public views and aggregates read it).
//
// Usage:
//   node scripts/migrate-legacy-analysis.js                                  # dry run (default): counts only, no writes
//   node scripts/migrate-legacy-analysis.js --confirm --env-file <file>      # write
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_KEY, PII_KEK_B64 (env or --env-file). Never printed. Output is counts only.
// No local backup file is written: analysis_enc IS the encrypted archive (restore = decrypt it and PATCH it back).

const fs = require("fs");
const { encryptField, decryptField } = require("../server/privacy/crypto");
const { redactDeep, assertPublishable } = require("../server/privacy/redact");
const { toPublicAnalysis } = require("../server/privacy/allowlist");
const { knownIdentity } = require("../server/privacy/views");

const PAGE = 200;
const MAX_PAGES = 500;
const ARCHIVE_KIND = "legacy_analysis_archive";
const DRAFT_KEYS = ["emailBuyer", "emailSeller", "emailRealtor"];
const piiAad = (id) => "inspection_reports:" + id + ":pii";
const analysisAad = (id) => "inspection_reports:" + id + ":analysis";
const COLS = "id,review_status,legal_hold,pii_enc,analysis_data,analysis_enc,report_text_excerpt,inspector_name,company_name,license_no,property_address,buyer_email,seller_email,realtor_email";

class CliError extends Error { constructor(code, exit = 1) { super(code); this.code = code; this.exit = exit; } }

function parseArgs(argv) {
  const o = { confirm: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--confirm") o.confirm = true;
    else if (a === "--env-file") o.envFile = argv[++i];
    else throw new CliError("UNKNOWN_ARGUMENT");
  }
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
  return {
    async all(select) {
      const out = [];
      for (let p = 0; p < MAX_PAGES; p++) {
        const r = await fetch(SB + "/rest/v1/inspection_reports?select=" + select + "&order=id.asc&limit=" + PAGE + "&offset=" + p * PAGE, { headers: H });
        const body = await jsonOf(r);
        if (!r.ok) throw new CliError("DB_READ_FAILED_" + r.status, 2);
        const rows = Array.isArray(body) ? body : [];
        out.push(...rows);
        if (rows.length < PAGE) return out;
      }
      throw new CliError("TOO_MANY_ROWS", 2);
    },
    async one(id, select) {
      const r = await fetch(SB + "/rest/v1/inspection_reports?id=eq." + encodeURIComponent(id) + "&select=" + select, { headers: H });
      if (!r.ok) return null;
      const body = await jsonOf(r);
      return Array.isArray(body) && body.length === 1 ? body[0] : null;
    },
    // guard is an extra PostgREST filter string (e.g. "&analysis_enc=not.is.null"); returns rows changed.
    async patch(id, patch, guard = "") {
      const r = await fetch(SB + "/rest/v1/inspection_reports?id=eq." + encodeURIComponent(id) + guard + "&select=id", {
        method: "PATCH", headers: { ...H, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(patch),
      });
      if (!r.ok) return 0;
      const body = await jsonOf(r);
      return Array.isArray(body) ? body.length : 0;
    },
  };
}

async function run(opts, { log = (s) => process.stdout.write(s + "\n"), db, gate = assertPublishable } = {}) {
  try { encryptField("probe", "probe"); } catch (_) { throw new CliError("PII_KEK_B64_NOT_CONFIGURED", 2); }
  if (!db) {
    const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
    if (!SB || !SK) throw new CliError("SUPABASE_NOT_CONFIGURED", 2);
    db = makeDb(SB, SK);
  }
  const write = !!opts.confirm;
  const S = {
    mode: write ? "confirm" : "dry-run", scanned: 0,
    eligible: 0, would_migrate: 0, migrated: 0, resumed: 0, already_migrated: 0,
    skipped_legal_hold: 0, skipped_not_approved: 0, skipped_nothing_to_migrate: 0, skipped_other_encrypted_analysis: 0,
    skipped_vault_undecryptable: 0, skipped_no_identity: 0, skipped_archive_mismatch: 0,
    failed_gate: 0, failed_roundtrip: 0, failed_archive_write: 0, failed_archive_verify: 0, failed_publish_write: 0, failed_publish_verify: 0,
    excerpts_to_null: 0, excerpts_nulled: 0, failures: 0,
  };
  const fail = (k) => { S[k]++; S.failures++; };

  const rows = await db.all(COLS);
  S.scanned = rows.length;
  for (const row of rows) {
    if (row.legal_hold !== false) { S.skipped_legal_hold++; continue; }
    if (row.review_status !== "approved") { S.skipped_not_approved++; continue; }

    const hasEnc = !isEmptyJson(row.analysis_enc);
    const hasAnalysis = isObj(row.analysis_data);
    const hasExcerpt = row.report_text_excerpt != null && String(row.report_text_excerpt) !== "";
    if (!hasEnc && !hasAnalysis && !hasExcerpt) { S.skipped_nothing_to_migrate++; continue; }

    // Identity (needed to redact). No readable vault or no identity values => cannot redact safely => skip.
    let vault;
    try { vault = decryptJson(row.pii_enc, piiAad(row.id)); } catch (_) { S.skipped_vault_undecryptable++; continue; }
    if (!isObj(vault)) { S.skipped_vault_undecryptable++; continue; }
    const known = knownOf(row, vault);
    if (!known.length) { S.skipped_no_identity++; continue; }

    // What is already in analysis_enc?
    let archive = null;
    if (hasEnc) {
      let a;
      try { a = decryptJson(row.analysis_enc, analysisAad(row.id)); } catch (_) { S.skipped_other_encrypted_analysis++; continue; }
      if (!isObj(a) || a.kind !== ARCHIVE_KIND) { S.skipped_other_encrypted_analysis++; continue; } // pending-review analysis etc.: not ours
      archive = a;
      const rawNow = isObj(row.analysis_data) ? row.analysis_data : null;
      const rawArch = isObj(a.analysis_data) ? a.analysis_data : null;
      let pubArch = null;
      try { pubArch = rawArch ? buildPublishable(rawArch, known) : null; } catch (_) { pubArch = null; }
      const publishedAlready = (rawArch ? same(rawNow, pubArch) : rawNow == null) && !hasExcerpt;
      if (publishedAlready) { S.already_migrated++; continue; }
      // Resume only if the live row still matches what was archived; otherwise someone changed it: stop.
      if (!(same(rawNow, rawArch) && (!hasExcerpt || same(row.report_text_excerpt, a.report_text_excerpt)))) { S.skipped_archive_mismatch++; continue; }
    }
    S.eligible++;

    // Build + gate in memory first (also in dry run).
    const raw = hasAnalysis ? row.analysis_data : null;
    let publishable = null;
    try {
      publishable = raw ? buildPublishable(raw, known) : null;
      if (publishable) gate(publishable, known);
    } catch (_) { fail("failed_gate"); continue; }

    const payload = archive || { v: 1, kind: ARCHIVE_KIND, analysis_data: raw, report_text_excerpt: hasExcerpt ? row.report_text_excerpt : null };
    let enc = row.analysis_enc;
    if (!archive) {
      try {
        enc = encryptField(JSON.stringify(payload), analysisAad(row.id));
        if (!same(decryptJson(enc, analysisAad(row.id)), payload)) throw new Error("mismatch");
      } catch (_) { fail("failed_roundtrip"); continue; }
    }
    if (hasExcerpt) S.excerpts_to_null++;
    if (!write) { S.would_migrate++; continue; }

    // 1. archive (skipped when resuming)
    if (!archive) {
      const guard = row.analysis_enc === null ? "&analysis_enc=is.null" : "";
      if ((await db.patch(row.id, { analysis_enc: enc }, guard + "&legal_hold=eq.false&review_status=eq.approved")) !== 1) { fail("failed_archive_write"); continue; }
      let back = null;
      try { back = await db.one(row.id, "id,analysis_enc,analysis_data,report_text_excerpt"); } catch (_) { back = null; }
      let ok = false;
      try { ok = !!back && same(decryptJson(back.analysis_enc, analysisAad(row.id)), payload) && same(back.analysis_data, raw) && (!hasExcerpt || same(back.report_text_excerpt, row.report_text_excerpt)); } catch (_) { ok = false; }
      if (!ok) { fail("failed_archive_verify"); continue; } // analysis_data untouched
    }

    // 2. publish (only reachable after the archive verified)
    const patch = { report_text_excerpt: null };
    if (publishable) patch.analysis_data = publishable;
    if ((await db.patch(row.id, patch, "&analysis_enc=not.is.null&legal_hold=eq.false&review_status=eq.approved")) !== 1) { fail("failed_publish_write"); continue; }

    // 3. verify
    let back2 = null;
    try { back2 = await db.one(row.id, "id,analysis_data,analysis_enc,report_text_excerpt"); } catch (_) { back2 = null; }
    let ok2 = false;
    try {
      ok2 = !!back2 && back2.report_text_excerpt == null && !isEmptyJson(back2.analysis_enc) &&
        (publishable ? same(back2.analysis_data, publishable) : true);
      if (ok2 && publishable) gate(back2.analysis_data, known);
    } catch (_) { ok2 = false; }
    if (!ok2) { fail("failed_publish_verify"); continue; }
    if (archive) S.resumed++;
    S.migrated++;
    if (hasExcerpt) S.excerpts_nulled++;
  }

  log(JSON.stringify(S));
  return S;
}

async function main(argv = process.argv.slice(2)) {
  try { const o = parseArgs(argv); loadEnvFile(o.envFile); const S = await run(o); process.exitCode = S.failures ? 4 : 0; }
  catch (e) {
    const code = e instanceof CliError ? e.code : "UNEXPECTED_ERROR";
    process.stderr.write(JSON.stringify({ error: code }) + "\n");
    process.exitCode = e instanceof CliError ? e.exit : 1;
  }
}

module.exports = { parseArgs, run, buildPublishable, knownOf, CliError, ARCHIVE_KIND };
if (require.main === module) main();
