// Schema guard: every inspection_reports column the code selects or inserts must exist either in the
// pre-migration table (columns the legacy app writes) or be added by db/migrations/0003. Catches the
// main-branch bug where year_built/property_type were selected but existed only on published_reports.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const PRE_MIGRATION = [
  "id", "created_at", "inspector_name", "company_name", "license_no", "property_address", "inspection_date",
  "submitted_by", "buyer_email", "seller_email", "realtor_email", "report_photos", "status", "report_year",
  "report_text_excerpt", "retention_until", "trust_score", "fraud_risk", "balance_score", "inspector_grade",
  "completeness_score", "technical_score", "objectivity_score", "analysis_data", "completed_at",
];
const mig = fs.readFileSync(path.join(ROOT, "db/migrations/0003_retention_review_kgate.sql"), "utf8");
const block = mig.slice(mig.indexOf("alter table public.inspection_reports"), mig.indexOf(";", mig.indexOf("alter table public.inspection_reports")));
const KNOWN = new Set([...PRE_MIGRATION, ...[...block.matchAll(/add column if not exists (\w+)/g)].map((m) => m[1])]);

const files = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith(".js") ? [path.join(dir, d.name)] : []));
const SOURCES = [...files("api"), ...files("server")].map((f) => [f, fs.readFileSync(path.join(ROOT, f), "utf8")]);

test("0003 adds year_built and property_type to inspection_reports (ingest writes them; k-gate groups on them)", () => {
  assert.ok(KNOWN.has("year_built") && KNOWN.has("property_type"));
});

test("every *_COLS list and inline inspection_reports select names only existing inspection_reports columns", () => {
  const bad = [];
  for (const [f, s] of SOURCES) {
    for (const m of s.matchAll(/const (\w+_COLS)\s*=\s*[`"]([^`"]+)[`"]/g)) {
      if (!/inspection_reports/.test(s)) continue;
      for (const c of m[2].split(",").map((x) => x.trim()).filter((x) => x && !x.startsWith("$"))) if (!KNOWN.has(c)) bad.push(`${f} ${m[1]}: ${c}`);
    }
    for (const m of s.matchAll(/inspection_reports\?[^`"\n]*?select=([A-Za-z_,]+)/g)) {
      for (const c of m[1].split(",").filter(Boolean)) if (!KNOWN.has(c)) bad.push(`${f} inline: ${c}`);
    }
  }
  assert.deepStrictEqual(bad, []);
});
