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

test("pickReportId and normalizeReportRow prefer r.id when it is a rpt_ token, then public_id, then reportPublicId; never a raw id", async () => {
  const { pickReportId, normalizeReportRow, isRptId } = await load("reportData.mjs");
  const uuid = "3f2b8c1e-6a4d-4f5e-9a3b-0c1d2e3f4a5b";
  const short = "rpt_shortId";
  assert.equal(isRptId(PID), true);
  assert.equal(isRptId(short), true);
  assert.equal(isRptId(uuid), false);
  assert.equal(isRptId("insp_" + "A".repeat(22)), false);

  // r.id wins when it is a rpt_ token, even if public_id also is.
  assert.equal(pickReportId({ id: PID, public_id: PID2, reportPublicId: PID2 }), PID);
  // Fallback through public_id, then reportPublicId.
  assert.equal(pickReportId({ id: uuid, public_id: PID2 }), PID2);
  assert.equal(pickReportId({ id: uuid, public_id: "nope", reportPublicId: PID }), PID);
  assert.equal(pickReportId({ id: uuid, public_id: "nope" }), null);
  assert.equal(pickReportId({ id: short }), short);
  assert.equal(pickReportId(null), null);

  const fromId = normalizeReportRow({ id: PID, public_id: PID2, review_status: "approved" });
  assert.equal(fromId.id, PID);
  assert.equal(fromId.public_id, PID);
  const fromPublic = normalizeReportRow({ id: uuid, public_id: PID });
  assert.equal(fromPublic.id, PID);
  const fromAlt = normalizeReportRow({ reportPublicId: PID });
  assert.equal(fromAlt.id, PID);
  const none = normalizeReportRow({ id: uuid, public_id: "nope" });
  assert.equal(none.id, null);
  assert.equal(none.public_id, null);
});

test("normalizeReportRow reads impacted_sale when present and stays false when it is absent", async () => {
  const { normalizeReportRow } = await load("reportData.mjs");
  assert.equal(normalizeReportRow({ public_id: PID, impacted_sale: true }).impactedSale, true);
  assert.equal(normalizeReportRow({ public_id: PID, impacted_sale: false }).impactedSale, false);
  assert.equal(normalizeReportRow({ public_id: PID }).impactedSale, false);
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
  const { normalizeQueueItem, canApprove } = await load("staffReviewData.mjs");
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
  const { reviewErrorMessage } = await load("staffReviewData.mjs");
  assert.match(reviewErrorMessage(403, { error: "FORBIDDEN" }), /staff/i);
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

test("App.jsx: review queue calls live only in the staff chunk; the Review view is admin or flag-gated analyst", () => {
  const app = read("App.jsx");
  assert.doesNotMatch(app, /review_(queue|approve|reject)/);
  assert.match(app, /isAdmin\|\|\(isAnalyst&&REVIEW_QUEUE_ANALYST_ENABLED\)\?\[\["review","Review"\]\]/);
  assert.match(app, /view==="review"&&\(\(isAdmin\|\|\(isAnalyst&&REVIEW_QUEUE_ANALYST_ENABLED\)\)\?/);
  const staff = read("staffViews.jsx");
  assert.match(staff, /import StaffReviewQueue from "\.\/StaffReviewQueue"/);
  assert.match(staff, /view==="review"/);
  assert.match(read("StaffReviewQueue.jsx"), /from "\.\/staffReviewData\.mjs"/);
});

test("non-inspectors see a My Reports heading on the myinspections view", () => {
  const app = read("App.jsx");
  assert.match(app, /view==="myinspections"\?\(isInspector\?"My Inspections":"My Reports"\)/);
  assert.match(app, /session&&!isStaff&&!isInspector\?\[\["myinspections","My Reports"\]\]/);
});

test("staff Rankings load raw staff rows and group by inspector_public_id, never by name", () => {
  const staff = read("staffViews.jsx");
  assert.match(staff, /inspector_public_id/);
  assert.match(staff, /insp_\[A-Za-z0-9_-\]\{22\}/);
  assert.match(staff, /function YearlyRankings/);
  // Does not use the main-bundle normalizer (which drops scores) and does not
  // group by a personal name.
  assert.doesNotMatch(staff, /normalizeReportRow/);
  const fn = staff.slice(staff.indexOf("function YearlyRankings"), staff.indexOf("export default function StaffViews"));
  assert.doesNotMatch(fn, /inspector_name|inspectorName/);
  assert.match(fn, /r\.inspector_public_id/);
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
  for (const name of ["PAYMENTS_ENABLED", "PUBLIC_REGISTRY_ENABLED", "GRADES_ENABLED", "REPORT_PHOTOS_ENABLED", "DISPUTE_FILING_ENABLED", "REVIEW_QUEUE_ANALYST_ENABLED"]) {
    assert.match(cfg, new RegExp(`export const ${name} = String\\(`), name);
  }
  assert.equal((cfg.match(/\|\| "false"/g) || []).length, 6);
  // the three VAL flags are default-off build-time constants (direct === "true"
  // so the bundler can drop their code); test/val.test.js proves the dist
  for (const name of ["VAL_ENABLED", "UPLOAD_SHARING_CONSENT_ENABLED", "VAL_PDF_ENABLED"]) {
    assert.match(cfg, new RegExp(`export const ${name} = import\\.meta\\.env\\.VITE_${name} === "true";`), name);
  }
  assert.equal((cfg.match(/=== "true";/g) || []).length, 3 + 7, "7 String() flags + 3 direct flags");
  // the founder approved publishing /privacy on Dec 4, 2026
  assert.match(cfg, /VITE_PRIVACY_PAGES_ENABLED\) \|\| "true"/);
  // the photo tab and dispute filing are gated by those flags
  assert.match(read("App.jsx"), /REPORT_PHOTOS_ENABLED\?\["photos"\]/);
  assert.match(read("DisputeComponents.jsx"), /!DISPUTE_FILING_ENABLED\|\|/);
});


test("photoRejection allows jpeg/png/webp under 10 MB and rejects other types or larger files", async () => {
  const { photoRejection, PHOTO_MAX_BYTES, PHOTO_ACCEPT } = await load("reportData.mjs");
  assert.equal(PHOTO_ACCEPT, "image/jpeg,image/png,image/webp");
  assert.equal(PHOTO_MAX_BYTES, 10 * 1024 * 1024);
  assert.equal(photoRejection({ type: "image/jpeg", name: "a.jpg", size: 100 }), null);
  assert.equal(photoRejection({ type: "image/png", name: "a.png", size: 100 }), null);
  assert.equal(photoRejection({ type: "image/webp", name: "a.webp", size: 100 }), null);
  assert.equal(photoRejection({ type: "image/jpg", name: "a.jpg", size: 100 }), null);
  assert.equal(photoRejection({ type: "", name: "shot.JPEG", size: 100 }), null);
  assert.match(photoRejection({ type: "image/svg+xml", name: "x.svg", size: 100 }), /JPEG, PNG, or WebP/i);
  assert.match(photoRejection({ type: "image/gif", name: "x.gif", size: 100 }), /JPEG, PNG, or WebP/i);
  assert.match(photoRejection({ type: "image/jpeg", name: "big.jpg", size: PHOTO_MAX_BYTES + 1 }), /10 MB/i);
  assert.equal(photoRejection({ type: "image/jpeg", name: "ok.jpg", size: PHOTO_MAX_BYTES }), null);
});

test("App.jsx photo inputs use the exact jpeg/png/webp accept string", () => {
  const app = read("App.jsx");
  assert.match(app, /accept="image\/jpeg,image\/png,image\/webp"/);
  assert.doesNotMatch(app, /accept="image\/\*"/);
  assert.match(app, /photoRejection\(file\)/);
});

test("AdminDeleteButton no longer trusts localStorage for the role", () => {
  const f = read("components/AdminDeleteButton.jsx");
  assert.doesNotMatch(f, /localStorage\.(get|set)Item/);
  assert.doesNotMatch(f, /adminUserId/);
  assert.match(f, /deleteInspector\(token/);
});

test("archived reports are never ranked; legal hold has a friendly message", () => {
  assert.match(read("staffViews.jsx"), /function isRankable\(r\) \{\n  if \(r\.status === "archived" \|\| r\.archived_at\) return false;/);
  assert.match(read("App.jsx"), /data\.code==="LEGAL_HOLD"/);
});
