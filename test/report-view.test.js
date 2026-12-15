// Owner/non-admin report view: emit allowlisted analysis_data (same as analysis) and created_at.
// year_built/property_type columns now exist (do not regress to omitting them from selects).
// No PII, no pii_enc, no staff-only or email-draft keys for non-admins.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const { toLegacyReportView, STAFF_ONLY_KEYS, LEGACY_REPORT_FORBIDDEN_KEYS } = require("../server/privacy/allowlist");
const { toReportView } = require("../server/privacy/views");

const STAFF_OR_DRAFT = /fraud|inspector_?grade|inspectorGrade|redFlags|emailBuyer|emailSeller|emailRealtor|pii_enc|analysis_enc/i;
const ROW = {
  id: "r1", public_id: "rpt_Ab3CdEfGhIjKlMnOpQrStU", submitted_by: "u-owner", status: "complete",
  review_status: "approved", created_at: "2026-03-04T05:06:07Z", inspection_date: "2026-03-01",
  inspector_name: "Zed Fictitious", company_name: "Fictional Co", license_no: "ZZ-00000",
  property_address: "1 Nowhere Ln, Testville, TX 00000", buyer_email: "b@example.test",
  seller_email: "s@example.test", pii_enc: null, // no vault: legacy plaintext identity columns supply the known values
  report_year: 2026, year_built: 1994, property_type: "Single family", trust_score: 70,
  inspector_grade: "F", fraud_risk: "High",
  analysis_data: {
    trustScore: 70, summary: "Synthetic summary.", fraudRisk: "High", inspectorGrade: "F",
    redFlags: ["x"], emailBuyer: "draft", dealBreakers: [{ item: "Roof", severity: "critical", extra: "drop" }],
  },
};

test("toLegacyReportView: analysis_data is the same allowlisted analysis; created_at is the real column or omitted, never inspection_date", () => {
  const out = toLegacyReportView({ ...ROW, published_at: "2026-04-01T00:00:00Z" });
  assert.ok(out.analysis_data, "analysis_data present for the live frontend");
  assert.strictEqual(out.analysis_data, out.analysis);
  assert.strictEqual(out.analysis_data.summary, "Synthetic summary.");
  assert.deepStrictEqual(out.analysis_data.dealBreakers, [{ item: "Roof", severity: "critical" }]);
  assert.strictEqual(out.created_at, "2026-03-04T05:06:07Z");
  for (const k of [...STAFF_ONLY_KEYS, "emailBuyer", "emailSeller", "emailRealtor", "pii_enc"]) {
    assert.ok(!(k in out), k);
    assert.ok(!(k in (out.analysis_data || {})), k);
  }
  assert.ok(!STAFF_OR_DRAFT.test(JSON.stringify(out)));
  assert.ok(!/Fictitious|ZZ-00000|Nowhere|example\.test|should-never-appear/.test(JSON.stringify(out)));
  assert.ok(!("year_built" in out) && !("pii_enc" in out));
  assert.ok(LEGACY_REPORT_FORBIDDEN_KEYS.includes("pii_enc"));
  assert.ok(!LEGACY_REPORT_FORBIDDEN_KEYS.includes("analysis_data"));

  assert.strictEqual(toLegacyReportView({ ...ROW, published_at: undefined }).created_at, "2026-03-04T05:06:07Z");
  assert.notStrictEqual(toLegacyReportView({ ...ROW }).created_at, ROW.inspection_date);
  assert.ok(!("created_at" in toLegacyReportView({ ...ROW, created_at: null })));
  assert.ok(!("created_at" in toLegacyReportView({ ...ROW, created_at: undefined, inspection_date: "2026-03-01" })));
  assert.ok(!("analysis_data" in toLegacyReportView({ ...ROW, analysis_data: null, analysis: null })));
});

test("toReportView owner (non-admin): approved record has analysis_data + created_at; pending stub hides model text including analysis_data", () => {
  const approved = toReportView({ ...ROW, review_status: "approved" }, { isOwner: true });
  assert.ok(approved);
  assert.deepStrictEqual(approved.analysis_data, approved.analysis);
  assert.strictEqual(approved.analysis_data.summary, "Synthetic summary.");
  assert.ok(approved.created_at);
  assert.ok(!STAFF_OR_DRAFT.test(JSON.stringify(approved)));
  assert.ok(!/Fictitious|ZZ-00000|Nowhere|example\.test|should-never-appear/.test(JSON.stringify(approved)));
  assert.ok(!("pii_enc" in approved));

  const pending = toReportView({ ...ROW, review_status: "pending" }, { isOwner: true });
  assert.strictEqual(pending.review_status, "pending");
  assert.ok(!("analysis_data" in pending) && !("analysis" in pending) && !("summary" in pending));
  assert.ok(pending.created_at, "date remains on the pending stub");
  assert.ok(!/should-never-appear/.test(JSON.stringify(pending)));
});

test("get_reports still selects year_built and property_type (columns exist; do not revive the hotfix omit)", () => {
  const analyze = fs.readFileSync(path.join(__dirname, "../api/analyze.js"), "utf8");
  const share = fs.readFileSync(path.join(__dirname, "../api/share.js"), "utf8");
  assert.match(analyze, /year_built,property_type|year_built.*,\s*property_type/);
  // The REPORT_COLS list used by get_reports must include both.
  assert.match(analyze, /const REPORT_COLS = "[^"]*year_built[^"]*property_type[^"]*"/);
  // share open should also be able to select them when it loads a report (no workaround omit).
  assert.doesNotMatch(share, /pre-0001|only pre-migration/);
});
