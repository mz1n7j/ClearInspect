#!/usr/bin/env node
// Null leftover plaintext PII columns whose values are ALREADY stored in pii_enc.
// Does not invent or copy missing vault fields (use scripts/backfill-disputes-pii.js for that).
// DO NOT RUN on production until reviewed. Dry-run is the default (counts only; no writes, no values printed).
//
// Usage:
//   node scripts/null-legacy-plaintext.js
//   node scripts/null-legacy-plaintext.js --execute --env-file /workspace/secure-keys/vercel-prod-keys.env
//
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_KEY, PII_KEK_B64 (env or --env-file). Never printed.
// Covers:
//   inspection_reports: inspector_name, company_name, license_no, property_address,
//     buyer_email, seller_email, realtor_email, inspection_date  — only when pii_enc already holds the field
//   disputes: inspector_name, property_address, filed_by_email, filed_by_name — same rule
// report_text_excerpt is NOT in pii_enc (the vault is identity only) and is left alone.
// Rows the vault cannot decrypt are skipped (fail closed). Output is counts only.

const fs = require("fs");
const { encryptField, decryptField } = require("../server/privacy/crypto");

const PAGE = 200;
const MAX_PAGES = 500;
const reportAad = (id) => `inspection_reports:${id}:pii`;
const disputeAad = (id) => `disputes:${id}:pii`;
const REPORT_MAP = [
  ["inspector_name", "inspectorName"],
  ["company_name", "companyName"],
  ["license_no", "licenseNo"],
  ["property_address", "propertyAddress"],
  ["buyer_email", "buyerEmail"],
  ["seller_email", "sellerEmail"],
  ["realtor_email", "realtorEmail"],
  ["inspection_date", "inspectionDate"],
];
const DISPUTE_MAP = [
  ["inspector_name", "inspectorName"],
  ["property_address", "propertyAddress"],
  ["filed_by_email", "filedByEmail"],
  ["filed_by_name", "filedByName"],
];

class CliError extends Error { constructor(code, exit = 1) { super(code); this.code = code; this.exit = exit; } }

function parseArgs(argv) {
  const o = { execute: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--execute") o.execute = true;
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

const norm = (v) => String(v == null ? "" : v).trim().toLowerCase();
const present = (v) => v != null && String(v).trim() !== "";
const vaultHas = (vault, key, plain) => present(vault[key]) && (!present(plain) || norm(vault[key]) === norm(plain));

function parseVault(enc, aad) {
  if (!enc) return { ok: false, vault: {} };
  try { return { ok: true, vault: JSON.parse(decryptField(typeof enc === "string" ? JSON.parse(enc) : enc, aad)) || {} }; }
  catch (_) { return { ok: false, vault: {} }; }
}

function makeDb(SB, SK) {
  const H = { apikey: SK, Authorization: `Bearer ${SK}` };
  const jsonOf = async (r) => { const t = await r.text(); try { return t ? JSON.parse(t) : null; } catch (_) { return null; } };
  return {
    async all(table, select) {
      const out = [];
      for (let p = 0; p < MAX_PAGES; p++) {
        const r = await fetch(`${SB}/rest/v1/${table}?select=${select}&order=id.asc&limit=${PAGE}&offset=${p * PAGE}`, { headers: H });
        const body = await jsonOf(r);
        if (!r.ok) throw new CliError("DB_READ_FAILED_" + r.status, 2);
        const rows = Array.isArray(body) ? body : [];
        out.push(...rows);
        if (rows.length < PAGE) return out;
      }
      throw new CliError("TOO_MANY_ROWS", 2);
    },
    async patch(table, id, patch) {
      const r = await fetch(`${SB}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}&select=id`, {
        method: "PATCH", headers: { ...H, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(patch),
      });
      if (!r.ok) return 0;
      const body = await jsonOf(r);
      return Array.isArray(body) ? body.length : 0;
    },
  };
}

function plan(row, map, aad) {
  const pv = parseVault(row.pii_enc, aad);
  if (!pv.ok) return { skip: "undecryptable" };
  const patch = {};
  for (const [col, key] of map) {
    if (present(row[col]) && vaultHas(pv.vault, key, row[col])) patch[col] = null;
  }
  return Object.keys(patch).length ? { patch } : { skip: "nothing_to_null" };
}

async function run(opts, { log = (s) => process.stdout.write(s + "\n") } = {}) {
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) throw new CliError("SUPABASE_NOT_CONFIGURED", 2);
  try { encryptField("probe", "probe"); } catch (_) { throw new CliError("PII_KEK_B64_NOT_CONFIGURED", 2); }
  const db = makeDb(SB, SK);
  const dry = !opts.execute;
  const S = {
    mode: dry ? "dry-run" : "execute",
    reports_scanned: 0, reports_would_null: 0, reports_nulled: 0, reports_skipped_undecryptable: 0,
    reports_columns: {},
    disputes_scanned: 0, disputes_would_null: 0, disputes_nulled: 0, disputes_skipped_undecryptable: 0,
    disputes_columns: {},
    failures: 0,
  };
  const bump = (bag, col) => { bag[col] = (bag[col] || 0) + 1; };

  const reports = await db.all("inspection_reports", "id,pii_enc," + REPORT_MAP.map((m) => m[0]).join(","));
  S.reports_scanned = reports.length;
  for (const row of reports) {
    const p = plan(row, REPORT_MAP, reportAad(row.id));
    if (p.skip === "undecryptable") { S.reports_skipped_undecryptable++; continue; }
    if (!p.patch) continue;
    S.reports_would_null++;
    Object.keys(p.patch).forEach((c) => bump(S.reports_columns, c));
    if (dry) continue;
    if ((await db.patch("inspection_reports", row.id, p.patch)) !== 1) { S.failures++; continue; }
    S.reports_nulled++;
  }

  const disputes = await db.all("disputes", "id,pii_enc," + DISPUTE_MAP.map((m) => m[0]).join(","));
  S.disputes_scanned = disputes.length;
  for (const row of disputes) {
    const p = plan(row, DISPUTE_MAP, disputeAad(row.id));
    if (p.skip === "undecryptable") { S.disputes_skipped_undecryptable++; continue; }
    if (!p.patch) continue;
    S.disputes_would_null++;
    Object.keys(p.patch).forEach((c) => bump(S.disputes_columns, c));
    if (dry) continue;
    if ((await db.patch("disputes", row.id, p.patch)) !== 1) { S.failures++; continue; }
    S.disputes_nulled++;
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

module.exports = { parseArgs, run, plan, CliError };
if (require.main === module) main();
