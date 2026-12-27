#!/usr/bin/env node
// Backfill inspection_reports.analysis_data and report_text_excerpt into *_enc, then null plaintext.
// Run ONLY after hotfix/at-rest-limits-and-email-confirm is merged and deployed.
// Usage:
//   node scripts/backfill-analysis-excerpt-enc.js            # dry-run (counts only)
//   node scripts/backfill-analysis-excerpt-enc.js --confirm  # write after decrypt round-trip
const fs = require("fs");
const { encryptField, decryptField } = require("../server/privacy/crypto");
const { analysisAad, excerptAad, writeAnalysisData, writeExcerpt, readAnalysisData, readExcerpt } = require("../server/privacy/atRest");

const CONFIRM = process.argv.includes("--confirm");

function loadKeys() {
  const envFile = "/workspace/secure-keys/vercel-prod-keys.env";
  if (fs.existsSync(envFile) && !process.env.PII_KEK_B64) {
    for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  }
  encryptField("probe", "probe");
}

async function sb(method, pathAndQuery, body) {
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) throw new Error("db not configured");
  const r = await fetch(`${SB}/rest/v1/${pathAndQuery}`, {
    method,
    headers: { apikey: SK, Authorization: `Bearer ${SK}`, "Content-Type": "application/json", Prefer: "return=representation" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`supabase ${method} ${r.status}`);
  return text ? JSON.parse(text) : [];
}

async function main() {
  loadKeys();
  const rows = await sb("GET", "inspection_reports?select=id,analysis_data,analysis_data_enc,report_text_excerpt,report_text_excerpt_enc");
  const pending = (Array.isArray(rows) ? rows : []).filter((r) => (r.analysis_data && !r.analysis_data_enc) || (r.report_text_excerpt && !r.report_text_excerpt_enc));
  const summary = { mode: CONFIRM ? "write" : "dry-run", scanned: Array.isArray(rows) ? rows.length : 0, pending: pending.length, updated: 0, failed: 0 };
  if (!CONFIRM) { console.log(JSON.stringify(summary)); return; }
  for (const row of pending) {
    try {
      const patch = {};
      if (row.analysis_data && !row.analysis_data_enc) Object.assign(patch, writeAnalysisData(row.id, row.analysis_data));
      if (row.report_text_excerpt && !row.report_text_excerpt_enc) Object.assign(patch, writeExcerpt(row.id, row.report_text_excerpt));
      const check = { ...row, ...patch };
      if (patch.analysis_data_enc && JSON.stringify(readAnalysisData(check)) !== JSON.stringify(row.analysis_data)) throw new Error("analysis round-trip");
      if (patch.report_text_excerpt_enc && readExcerpt(check) !== row.report_text_excerpt) throw new Error("excerpt round-trip");
      const out = await sb("PATCH", `inspection_reports?id=eq.${encodeURIComponent(row.id)}`, patch);
      if (!out || (Array.isArray(out) && !out.length)) throw new Error("patch matched 0");
      summary.updated += 1;
    } catch (_) { summary.failed += 1; }
  }
  console.log(JSON.stringify(summary));
}
main().catch(() => { console.error(JSON.stringify({ error: "BACKFILL_FAILED" })); process.exit(1); });
