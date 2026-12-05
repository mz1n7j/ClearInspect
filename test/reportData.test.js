// Frontend contract tests for the Phase 2 API shapes (public "rpt_" ids,
// needs_review submissions, reduced parse, staff review queue, Bearer on
// /api/inspector). Pure helpers are imported from src/*.mjs; screens are
// checked by source guards because they need a browser.
// Run: node --test test/reportData.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("node:url");

const SRC = path.join(__dirname, "../src");
const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");
const load = (f) => import(pathToFileURL(path.join(SRC, f)).href);

const PID = "rpt_" + "A".repeat(22);
const PID2 = "rpt_" + "b-_".repeat(7) + "Z";

test("isPublicReportId accepts only rpt_ + 22 base64url chars", async () => {
  const { isPublicReportId } = await load("reportData.mjs");
  assert.equal(isPublicReportId(PID), true);
  assert.equal(isPublicReportId(PID2), true);
  assert.equal(isPublicReportId("3f2b8c1e-6a4d-4f5e-9a3b-0c1d2e3f4a5b"), false); // raw uuid
  assert.equal(isPublicReportId("rpt_short"), false);
  assert.equal(isPublicReportId("rpt_" + "A".repeat(23)), false);
  assert.equal(isPublicReportId(null), false);
  assert.equal(isPublicReportId(42), false);
});

test("normalizeReportRow: pending rows expose no model output; id is the public id", async () => {
  const { normalizeReportRow } = await load("reportData.mjs");
  const passthrough = (a) => ({ summary: (a && a.summary) || "", dealBreakers: (a && a.dealBreakers) || [] });
  const pending = normalizeReportRow({
    public_id: PID, state: "TX", review_status: "pending", can_flag: true,
    summary: "must not surface", analysis: { summary: "must not surface" }, trust_score: 91,
  }, passthrough);
  assert.equal(pending.id, PID);
  assert.equal(pending.reviewStatus, "pending");
  assert.equal(pending.analysis.summary, "");
  assert.equal("trust_score" in pending, false);
  assert.equal(pending.canFlag, true);
  assert.equal(pending.date, "");
});

test("normalizeReportRow: approved rows read analysis or analysis_data and created_at or published_at", async () => {
  const { normalizeReportRow } = await load("reportData.mjs");
  const passthrough = (a) => ({ summary: (a && a.summary) || "" });
  const a = normalizeReportRow({ public_id: PID, state: "CO", analysis: { summary: "main shape" }, published_at: "2026-03-05T12:00:00Z", inspection_year: 2026 }, passthrough);
  assert.equal(a.reviewStatus, "complete");
  assert.equal(a.analysis.summary, "main shape");
  assert.match(a.date, /2026/);
  assert.equal(a.inspectionYear, 2026);
  const b = normalizeReportRow({ public_id: PID, analysis_data: { summary: "hotfix shape" }, created_at: "2026-02-01T12:00:00Z" }, passthrough);
  assert.equal(b.analysis.summary, "hotfix shape");
  assert.match(b.date, /2026/);
});

test("normalizeReportRow: rows without a valid public id get id null (no raw id fallback)", async () => {
  const { normalizeReportRow } = await load("reportData.mjs");
  const r = normalizeReportRow({ id: "3f2b8c1e-6a4d-4f5e-9a3b-0c1d2e3f4a5b", public_id: "nope" });
  assert.equal(r.id, null);
  assert.equal(r.public_id, null);
});

test("normalizeReportRow keeps completeness_flags as counts only", async () => {
  const { normalizeReportRow } = await load("reportData.mjs");
  const r = normalizeReportRow({ public_id: PID, completeness_flags: { deal_breakers: 1, notable_issues: "3", minor_observations: -2, extra: "x" } });
  assert.deepEqual(r.completenessFlags, { deal_breakers: 1, notable_issues: 3, minor_observations: 0 });
  assert.equal(normalizeReportRow({ public_id: PID }).completenessFlags, null);
});

test("submissionFromResponse ignores any analysis in the body", async () => {
  const { submissionFromResponse } = await load("reportData.mjs");
  const s = submissionFromResponse({ reportPublicId: PID, status: "needs_review", saved: true, analysis: { trustScore: 90 }, reportId: "uuid" });
  assert.deepEqual(s, { publicId: PID, status: "needs_review", saved: true });
  assert.equal(submissionFromResponse({ reportPublicId: "uuid-like" }).publicId, null);
  assert.equal(submissionFromResponse(null).publicId, null);
});

test("parseHints keeps only state, zip3, inspectionYear, yearBuilt, propertyType", async () => {
  const { parseHints, hintLabels } = await load("reportData.mjs");
  const now = new Date("2026-12-04T00:00:00Z");
  const h = parseHints({
    state: "tx", zip3: "787", inspectionYear: 2025, yearBuilt: 1998, propertyType: "Single Family <b>",
    inspectorName: "Jane Doe", licenseNo: "TREC 123", street: "1 Main St", zip: "78701", buyerEmail: "buyer@email.com",
  }, now);
  assert.deepEqual(Object.keys(h).sort(), ["inspectionYear", "propertyType", "state", "yearBuilt", "zip3"]);
  assert.equal(h.state, "TX");
  assert.equal(h.zip3, "787");
  assert.equal(h.propertyType, "Single Family b");
  assert.deepEqual(hintLabels(h).map(([l]) => l), ["State", "ZIP area", "Inspected", "Built", "Type"]);
  const bad = parseHints({ state: "Texas", zip3: "78701", inspectionYear: 1800, yearBuilt: "abc", propertyType: 5 }, now);
  assert.deepEqual(bad, { state: "", zip3: "", inspectionYear: null, yearBuilt: null, propertyType: "" });
  assert.deepEqual(hintLabels(bad), []);
  assert.deepEqual(parseHints(undefined, now), bad);
});

test("normalizeQueueItem and canApprove", async () => {
  const { normalizeQueueItem, canApprove } = await load("reportData.mjs");
  const ok = normalizeQueueItem({ public_id: PID, state: "TX", inspection_year: 2026, year_built_decade: "1990s", property_type: "Condo",
    analysis: { summary: "s" }, gate_findings: [], decrypt_ok: true });
  assert.equal(ok.publicId, PID);
  assert.equal(canApprove(ok), true);
  const blocked = normalizeQueueItem({ public_id: PID, analysis: { summary: "s" }, gate_findings: [{ path: "summary", type: "email" }], decrypt_ok: true });
  assert.equal(canApprove(blocked), false);
  assert.deepEqual(blocked.gateFindings, [{ path: "summary", type: "email" }]);
  assert.equal(canApprove(normalizeQueueItem({ public_id: PID, analysis: null, gate_findings: [], decrypt_ok: false })), false);
  assert.equal(normalizeQueueItem({ public_id: "uuid" }), null);
  assert.equal(normalizeQueueItem({ id: "uuid-only" }), null);
});

test("reviewErrorMessage maps the API's review failures", async () => {
  const { reviewErrorMessage } = await load("reportData.mjs");
  assert.match(reviewErrorMessage(403, { error: "FORBIDDEN" }), /admin/i);
  assert.match(reviewErrorMessage(409, { error: "NOT_PENDING" }), /already reviewed/i);
  assert.match(reviewErrorMessage(422, { error: "PII_GATE_BLOCKED", findings: [{ path: "a", type: "email" }, { path: "b", type: "phone" }] }), /2 findings/);
  assert.match(reviewErrorMessage(401, {}), /sign in/i);
  assert.match(reviewErrorMessage(500, { error: "REVIEW_SAVE_FAILED" }), /could not/i);
});

test("inspector API helper always sends the Bearer token and refuses to run without one", async () => {
  const { inspectorRequest, registerCheckout, confirmRegistration, deleteInspector } = await load("inspectorApi.mjs");
  assert.throws(() => inspectorRequest("", {}), /AUTH_REQUIRED/);
  assert.throws(() => inspectorRequest(undefined, {}), /AUTH_REQUIRED/);
  const calls = [];
  const fake = (response) => async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => response }; };

  const free = await registerCheckout("tok123", { name: "x", licenseNo: "y" }, fake({ freeBeta: true, billing: "disabled" }));
  assert.equal(free.freeBeta, true);
  const paid = await registerCheckout("tok123", { name: "x", licenseNo: "y" }, fake({ url: "https://checkout.example/s" }));
  assert.equal(paid.freeBeta, false);
  assert.equal(paid.url, "https://checkout.example/s");
  await confirmRegistration("tok123", "cs_test_abcdefghij", fake({ success: true }));
  await deleteInspector("tok123", "L-1", fake({ success: true }));
  assert.equal(calls.length, 4);
  for (const c of calls) {
    assert.equal(c.url, "/api/inspector");
    assert.equal(c.init.headers.Authorization, "Bearer tok123");
    assert.doesNotMatch(c.init.body, /adminUserId/);
  }
  assert.equal(JSON.parse(calls[0].init.body).action, "register_checkout");
  assert.equal(JSON.parse(calls[2].init.body).action, "confirm");
  await assert.rejects(() => confirmRegistration("", "cs_test_abcdefghij", fake({})), /AUTH_REQUIRED/);
});

// ── source guards ────────────────────────────────────────────

test("App.jsx: no raw-id or old-shape reads remain", () => {
  const app = read("App.jsx");
  assert.doesNotMatch(app, /analysis_data/);
  assert.doesNotMatch(app, /data\.reportId\b/);
  assert.doesNotMatch(app, /modifiedGrades/);
  assert.doesNotMatch(app, /\.includes\("-"\)/);
  assert.doesNotMatch(app, /p\.(inspectorName|licenseNo|street|city|zip|companyName|buyerEmail)\b/); // parse result fields that no longer exist
  assert.doesNotMatch(app, /data\.analysis\b/);
  assert.match(app, /submissionFromResponse\(data\)/);
  assert.match(app, /parseHints\(data\.parsed\)/);
  assert.match(app, /isPublicReportId\(reportId\)/); // deleteReport
});

test("App.jsx: review queue calls live only in the staff chunk; the Review view is admin-gated", () => {
  const app = read("App.jsx");
  assert.doesNotMatch(app, /review_(queue|approve|reject)/);
  assert.match(app, /isAdmin\?\[\["review","Review"\]\]/);
  assert.match(app, /view==="review"&&\(isAdmin\?/);
  const staff = read("staffViews.jsx");
  assert.match(staff, /import StaffReviewQueue from "\.\/StaffReviewQueue"/);
  assert.match(staff, /view==="review"/);
});

test("StaffReviewQueue uses the three review modes with Bearer auth and public ids only", () => {
  const q = read("StaffReviewQueue.jsx");
  assert.match(q, /mode:"review_queue"/);
  assert.match(q, /review_approve/);
  assert.match(q, /review_reject/);
  assert.match(q, /Authorization":`Bearer \$\{session\?\.token\}`/);
  assert.match(q, /reportId:q\.publicId/);
  assert.doesNotMatch(q, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(q, /localStorage\.(get|set)Item/);
});

test("report ids sent to the API are public ids (flag_impact, delete, share, party emails)", () => {
  const app = read("App.jsx");
  assert.match(app, /isPublicReportId\(report\.id\)\)return;\s*const next/); // toggleImpact guard
  assert.match(app, /const isSaved = isPublicReportId\(report\?\.id\)/);
  assert.match(app, /mode:"send_party_emails",reportId/);
});

test("flags that need unmerged backend work default to false", () => {
  const cfg = read("config.js");
  for (const name of ["PAYMENTS_ENABLED", "PUBLIC_REGISTRY_ENABLED", "PRIVACY_PAGES_ENABLED", "GRADES_ENABLED", "REPORT_PHOTOS_ENABLED", "DISPUTE_FILING_ENABLED"]) {
    assert.match(cfg, new RegExp(`export const ${name} = String\\(`), name);
  }
  assert.equal((cfg.match(/\|\| "false"/g) || []).length, 6);
  // the photo tab and dispute filing are gated by those flags
  assert.match(read("App.jsx"), /REPORT_PHOTOS_ENABLED\?\["photos"\]/);
  assert.match(read("DisputeComponents.jsx"), /!DISPUTE_FILING_ENABLED\|\|/);
});

test("AdminDeleteButton no longer trusts localStorage for the role", () => {
  const f = read("components/AdminDeleteButton.jsx");
  assert.doesNotMatch(f, /localStorage\.(get|set)Item/);
  assert.doesNotMatch(f, /adminUserId/);
  assert.match(f, /deleteInspector\(token/);
});
