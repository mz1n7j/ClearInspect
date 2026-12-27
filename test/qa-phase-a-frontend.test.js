// Phase A add-ons for the live frontend (rpt_ ids only): photos, report-row contract,
// dispute_analyst staff review, inspector checkout, inspector_public_id. Synthetic fixtures.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) {
  process.env[k] = process.env[k] || crypto.randomBytes(32).toString("base64");
}
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || "re_test";
process.env.EMAIL_FROM = process.env.EMAIL_FROM || "noreply@example.test";
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_x";
delete process.env.BILLING_ENABLED;

const { publicId } = require("../server/privacy/crypto");
const { toReportView, inspectorPublicId } = require("../server/privacy/views");

const INTERNAL = "55555555-0000-4000-8000-000000000005";
const PUBLIC = publicId("rpt", INTERNAL);
const LICENSE_HASH = "abc123licensehashffffffffffffffffffffffffffffffffffffffffffffffff";
const INSP_ID = publicId("insp", LICENSE_HASH);

const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };
async function call(file, body, headers = {}, method = "POST") {
  delete require.cache[require.resolve(file)];
  const h = require(file); const res = mkRes();
  await h({ method, body, headers, query: {} }, res); return res;
}

function approvedRow(extra = {}) {
  return {
    id: INTERNAL, public_id: PUBLIC, submitted_by: "u-owner",
    status: "complete", review_status: "approved", created_at: "2026-03-04T05:06:07Z",
    published_at: "2026-03-05T00:00:00Z", inspection_date: "2026-03-01",
    report_year: 2026, state: "TX", city: "Testville", zip3: "787",
    year_built: 1994, property_type: "Single family",
    trust_score: 80, balance_score: 50, completeness_score: 70, technical_score: 70, objectivity_score: 70,
    inspector_grade: "B", fraud_risk: "Low",
    inspector_name: "Zed Fictitious", company_name: "Fictional Co", license_no: "ZZ-00000",
    license_hash: LICENSE_HASH, property_address: "1 Nowhere Ln, Testville, TX 00000",
    analysis_data: { summary: "Roof wear consistent with age.", trustScore: 80, dealBreakers: [] },
    impacted_sale: true, report_photos: [{ path: "u-owner/x.jpg", section: "Roof" }],
    ...extra,
  };
}

test("report rows expose id=public_id, created_at, status, analysis_data, and owner-only impacted_sale", () => {
  const row = approvedRow();
  const owner = toReportView(row, { staff: false, isOwner: true });
  assert.strictEqual(owner.id, PUBLIC);
  assert.strictEqual(owner.public_id, PUBLIC);
  assert.ok(!/55555555/.test(JSON.stringify(owner)));
  assert.strictEqual(owner.status, "complete");
  assert.strictEqual(owner.created_at, "2026-03-04T05:06:07Z");
  assert.strictEqual(owner.reportPublicId, PUBLIC);
  assert.strictEqual(owner.id, owner.public_id);
  assert.strictEqual(owner.id, owner.reportPublicId);
  assert.strictEqual(owner.analysis_data.summary, "Roof wear consistent with age.");
  assert.deepStrictEqual(owner.analysis_data, owner.analysis);
  assert.strictEqual(owner.impacted_sale, true);
  assert.ok(!("inspector_name" in owner) && !("license_no" in owner));

  const staff = toReportView(row, { staff: true });
  assert.strictEqual(staff.id, PUBLIC);
  assert.strictEqual(staff.inspector_public_id, INSP_ID);
  assert.match(staff.inspector_public_id, /^insp_[A-Za-z0-9_-]{22}$/);
  assert.strictEqual(staff.inspector_public_id, inspectorPublicId(row));
  assert.ok(!("inspector_name" in staff) && !("license_no" in staff) && !("company_name" in staff) && !("license_hash" in staff));
  assert.strictEqual(staff.impacted_sale, true);
  assert.strictEqual(staff.status, "complete");
});

test("template.get_photos resolves rpt_ public_id and keeps the ownership check", async () => {
  const row = approvedRow();
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url));
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) {
      const t = String((opts.headers || {}).Authorization || "").replace(/^Bearer /, "");
      if (t === "owner") return ok({ id: "u-owner", email: "owner@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" });
      if (t === "other") return ok({ id: "u-other", email: "other@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" });
      return ok({ msg: "bad" }, 401);
    }
    if (u.includes("/rest/v1/profiles")) {
      const id = decodeURIComponent((u.match(/id=eq\.([^&]+)/) || [])[1] || "");
      return ok([{ role: id === "u-owner" ? "realtor" : "buyer" }]);
    }
    if (u.includes("/rest/v1/inspection_reports") && u.includes("public_id=eq.")) return ok([row]);
    if (u.includes("/rest/v1/inspection_reports")) return ok([]);
    if (u.includes("/storage/v1/object/authenticated/")) { // legacy plaintext object (valid 1x1 JPEG); served only after metadata stripping
      const jpg = Buffer.from("ffd8ffc0000b080001000101011100ffda000801010000003f0000ffd9", "hex");
      return { ok: true, status: 200, arrayBuffer: async () => jpg.buffer.slice(jpg.byteOffset, jpg.byteOffset + jpg.length) };
    }
    return ok([]);
  };
  let res = await call("../api/template", { action: "get_photos", reportId: PUBLIC }, { authorization: "Bearer owner" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.ok(Array.isArray(res.body.photos) && res.body.photos.length === 1);

  res = await call("../api/template", { action: "get_photos", reportId: PUBLIC }, { authorization: "Bearer other" });
  assert.strictEqual(res.code, 403);
  assert.strictEqual(res.body.restricted, true);
});

function installAnalyzeFetch({ role = "admin", userId = "u-admin", reports = [], deleted = [], audit = [] } = {}) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url)); const m = opts.method || "GET";
    calls.push({ u, m, body: opts.body ? String(opts.body) : "" });
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) return ok({ id: userId, email: `${role}@example.test` });
    if (u.includes("/rest/v1/profiles")) return ok([{ role }]);
    if (u.includes("/rest/v1/audit_log") && m === "POST") { audit.push(JSON.parse(opts.body || "{}")); return ok(undefined, 201); }
    if (u.includes("/rest/v1/inspection_reports") && m === "DELETE") { deleted.push(u); return ok(null, 204); }
    if (u.includes("/rest/v1/inspection_reports") && m === "PATCH") {
      const body = JSON.parse(opts.body || "{}");
      if (/legal_hold=eq\.true/.test(u)) return ok([]);
      const held = /legal_hold=eq\.false/.test(u);
      const byId = (u.match(/[?&]id=eq\.([^&]+)/) || [])[1];
      const hit = reports.filter((r) => (!byId || r.id === byId) && (!held || r.legal_hold !== true));
      hit.forEach((r) => Object.assign(r, body));
      return hit.length ? ok(hit) : ok([]);
    }
    if (u.includes("/rest/v1/inspection_reports")) {
      const byPid = u.match(/public_id=eq\.([^&]+)/);
      const byId = u.match(/[?&]id=eq\.([^&]+)/);
      let rows = reports.slice();
      if (byPid) rows = rows.filter((r) => r.public_id === byPid[1]);
      else if (byId) rows = rows.filter((r) => r.id === byId[1]);
      if (/review_status=eq\.pending/.test(u)) rows = rows.filter((r) => r.review_status === "pending");
      if (/submitted_by=eq\./.test(u)) {
        const sub = decodeURIComponent((u.match(/submitted_by=eq\.([^&]+)/) || [])[1] || "");
        rows = rows.filter((r) => r.submitted_by === sub);
      }
      if (/archived_at=is\.null/.test(u)) rows = rows.filter((r) => r.archived_at == null && r.status !== "archived");
      return ok(rows);
    }
    if (u.includes("/rest/v1/") && m === "DELETE") { deleted.push(u); return ok(null, 204); }
    return ok([]);
  };
  return { calls, deleted, audit };
}

test("dispute_analyst can use review_queue, review_approve, review_reject, and the staff get_reports view", async () => {
  const { encryptField } = require("../server/privacy/crypto");
  const pending = approvedRow({
    review_status: "pending", status: "complete",
    analysis_enc: encryptField(JSON.stringify({ summary: "Roof wear consistent with age.", trustScore: 80 }), `inspection_reports:${INTERNAL}:analysis`),
    analysis_data: null, submitted_by: "u-owner",
  });
  installAnalyzeFetch({ role: "dispute_analyst", userId: "u-analyst", reports: [pending] });

  let res = await call("../api/analyze", { mode: "review_queue" }, { authorization: "Bearer t-analyst" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.ok(Array.isArray(res.body.items) && res.body.items.length === 1);
  assert.strictEqual(res.body.items[0].public_id, PUBLIC);

  res = await call("../api/analyze", { mode: "review_approve", reportId: PUBLIC }, { authorization: "Bearer t-analyst" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(pending.review_status, "approved");

  pending.review_status = "pending";
  res = await call("../api/analyze", { mode: "review_reject", reportId: PUBLIC }, { authorization: "Bearer t-analyst" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(pending.review_status, "rejected");

  const listed = [approvedRow({ submitted_by: "u-owner" }), approvedRow({ id: "66666666-0000-4000-8000-000000000006", public_id: publicId("rpt", "66666666-0000-4000-8000-000000000006"), submitted_by: "u-other" })];
  // second row needs matching license or own hash; fine
  listed[1].id = "66666666-0000-4000-8000-000000000006";
  installAnalyzeFetch({ role: "dispute_analyst", userId: "u-analyst", reports: listed });
  res = await call("../api/analyze", { mode: "get_reports" }, { authorization: "Bearer t-analyst" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.viewerRole, "dispute_analyst");
  assert.ok(res.body.reports.length >= 2, "staff see all reports, not only their own");
  assert.ok(res.body.reports.every((r) => r.id && r.id.startsWith("rpt_")));
  assert.ok(res.body.reports.some((r) => r.inspector_public_id === INSP_ID));
  assert.ok(!JSON.stringify(res.body).includes("Zed Fictitious"));
  assert.ok(!JSON.stringify(res.body).includes("ZZ-00000"));
});

test("delete_report is admin-only archive: dispute_analyst is 403; admin unpublishes; legal_hold is refused; row is never hard-deleted", async () => {
  const { isArchived } = require("../server/privacy/views");
  const row = approvedRow({ legal_hold: false });
  const a = installAnalyzeFetch({ role: "dispute_analyst", userId: "u-analyst", reports: [row] });
  let res = await call("../api/analyze", { mode: "delete_report", reportId: PUBLIC }, { authorization: "Bearer t-analyst" });
  assert.strictEqual(res.code, 403);
  assert.strictEqual(a.deleted.length, 0);
  assert.strictEqual(row.status, "complete");

  const b = installAnalyzeFetch({ role: "admin", userId: "u-admin", reports: [row] });
  res = await call("../api/analyze", { mode: "delete_report", reportId: PUBLIC }, { authorization: "Bearer t-admin" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.archived, true);
  assert.ok(!b.deleted.some((u) => /inspection_reports|email_sends|report_shares|correction_requests/.test(u)), "nothing is hard-deleted");
  assert.strictEqual(row.status, "archived");
  assert.ok(row.archived_at);
  assert.strictEqual(row.archived_by, "u-admin");
  assert.strictEqual(row.published_at, null);
  assert.ok(row.analysis_data, "findings are kept");
  assert.ok(isArchived(row));
  const patch = b.calls.find((c) => c.m === "PATCH" && /inspection_reports/.test(c.u));
  assert.ok(patch && /legal_hold=eq\.false/.test(patch.u));
  assert.ok(b.audit.some((x) => x.action === "report_archive" && x.target_id === PUBLIC && x.actor === "u-admin"));
  assert.ok(!JSON.stringify(b.audit).includes("Zed Fictitious"));

  // Idempotent second call.
  res = await call("../api/analyze", { mode: "delete_report", reportId: PUBLIC }, { authorization: "Bearer t-admin" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(b.audit.filter((x) => x.action === "report_archive").length, 1);

  const held = approvedRow({ legal_hold: true });
  const c = installAnalyzeFetch({ role: "admin", userId: "u-admin", reports: [held] });
  res = await call("../api/analyze", { mode: "delete_report", reportId: PUBLIC }, { authorization: "Bearer t-admin" });
  assert.strictEqual(res.code, 403);
  assert.strictEqual(res.body.code, "LEGAL_HOLD");
  assert.strictEqual(held.status, "complete");
  assert.strictEqual(held.archived_at, undefined);
  assert.strictEqual(c.audit.length, 0);
});

test("archived reports are hidden from every non-staff view and from rankings, but staff get_reports still lists them", async () => {
  const { toReportView, isApproved, isArchived } = require("../server/privacy/views");
  const { isRankable } = (() => {
    // Mirror staffViews.isRankable rule: archived reports are not ranked.
    return { isRankable: (r) => !(r.status === "archived" || r.archived_at) && String(r.review_status || "").toLowerCase() !== "pending" && String(r.review_status || "").toLowerCase() !== "rejected" && typeof (r.trust_score) === "number" };
  })();
  const live = approvedRow({ legal_hold: false, submitted_by: "u-owner" });
  const archivedId = "66666666-0000-4000-8000-000000000006";
  const archived = approvedRow({ id: archivedId, public_id: publicId("rpt", archivedId), legal_hold: false, submitted_by: "u-owner", status: "archived", archived_at: "2026-12-04T00:00:00Z", published_at: null });
  assert.ok(isArchived(archived) && !isApproved(archived));
  assert.strictEqual(toReportView(archived, { staff: false, isOwner: true }), null);
  assert.strictEqual(toReportView(archived, { invited: true }), null);
  const staffView = toReportView(archived, { staff: true });
  assert.ok(staffView);
  assert.strictEqual(staffView.status, "archived");
  assert.ok(!isRankable(archived));
  assert.ok(isRankable(live));

  const listed = [live, archived];
  installAnalyzeFetch({ role: "realtor", userId: "u-owner", reports: listed });
  let res = await call("../api/analyze", { mode: "get_reports" }, { authorization: "Bearer owner" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.reports.length, 1);
  assert.strictEqual(res.body.reports[0].id, PUBLIC);
  assert.notStrictEqual(res.body.reports[0].status, "archived");

  installAnalyzeFetch({ role: "admin", userId: "u-admin", reports: listed });
  res = await call("../api/analyze", { mode: "get_reports" }, { authorization: "Bearer admin" });
  assert.strictEqual(res.code, 200);
  assert.ok(res.body.reports.some((r) => r.status === "archived"));
  assert.ok(res.body.reports.some((r) => r.status !== "archived"));
  // Frontend owns staffViews.isRankable (skip archived) and App.jsx archive confirm copy; do not assert those here.
  const fs = require("fs"), path = require("path");
  const shareSrc = fs.readFileSync(path.join(__dirname, "../api/share.js"), "utf8");
  assert.match(shareSrc, /isArchived\(report\)/);
});

test("flag_impact is owner-writable only and get_reports returns the persisted flag", async () => {
  const row = approvedRow({ impacted_sale: false, submitted_by: "u-owner" });
  installAnalyzeFetch({ role: "realtor", userId: "u-owner", reports: [row] });
  let res = await call("../api/analyze", { mode: "flag_impact", reportId: PUBLIC, impacted: true }, { authorization: "Bearer owner" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.impacted, true);
  assert.strictEqual(row.impacted_sale, true);

  installAnalyzeFetch({ role: "admin", userId: "u-admin", reports: [row] });
  res = await call("../api/analyze", { mode: "flag_impact", reportId: PUBLIC, impacted: false }, { authorization: "Bearer admin" });
  assert.strictEqual(res.code, 403);

  installAnalyzeFetch({ role: "realtor", userId: "u-owner", reports: [row] });
  res = await call("../api/analyze", { mode: "get_reports" }, { authorization: "Bearer owner" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.reports.length, 1);
  const out = res.body.reports[0];
  assert.strictEqual(out.id, PUBLIC);
  assert.strictEqual(out.status, "complete");
  assert.ok(out.created_at);
  assert.ok(out.analysis_data);
  assert.strictEqual(out.impacted_sale, true);
  assert.strictEqual(out.can_flag, true);
});

test("report rows and ingest responses emit id, public_id, and reportPublicId, all equal to the public_id", async () => {
  const row = approvedRow();
  const owner = toReportView(row, { staff: false, isOwner: true });
  const staff = toReportView(row, { staff: true });
  for (const out of [owner, staff]) {
    assert.strictEqual(out.id, PUBLIC);
    assert.strictEqual(out.public_id, PUBLIC);
    assert.strictEqual(out.reportPublicId, PUBLIC);
    assert.match(out.id, /^rpt_[A-Za-z0-9_-]{22}$/);
  }

  process.env.AI_ANALYSIS_ENABLED = "true";
  process.env.AI_DAILY_SPEND_CAP_USD = process.env.AI_DAILY_SPEND_CAP_USD || "25";
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "anthropic-test";
  const inserted = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url); const m = opts.method || "GET";
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) return ok({ id: "u-owner", email: "owner@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" });
    if (u.includes("/rest/v1/profiles")) return ok([{ role: "realtor", subscription_status: "free_beta", inspection_count: 0 }]);
    if (u.includes("api.anthropic.com")) return ok({ content: [{ type: "text", text: JSON.stringify({ summary: "Roof wear consistent with age.", trustScore: 80 }) }] });
    if (u.includes("/rest/v1/audit_log")) return ok(undefined, 201);
    if (u.includes("/rest/v1/inspection_reports") && m === "POST") {
      const body = JSON.parse(opts.body || "{}");
      inserted.push(body);
      return ok([body], 201);
    }
    if (u.includes("/rest/v1/inspection_reports") && m === "PATCH") {
      const body = JSON.parse(opts.body || "{}");
      inserted.forEach((r) => Object.assign(r, body));
      return ok(inserted);
    }
    if (u.includes("/rest/v1/inspection_reports")) return ok(inserted);
    if (u.includes("/rest/v1/")) return ok([], 201);
    return ok([]);
  };
  try {
    const res = await call("../api/analyze", {
      mode: "analyze",
      reportText: "Synthetic report text. ".repeat(20),
      inspectorName: "Sample Inspector A",
      propertyAddress: "1 Example Way, Testville, TX 00000",
      yearBuilt: 1994, propertyType: "Single family",
    }, { authorization: "Bearer owner" });
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.id, res.body.public_id);
    assert.strictEqual(res.body.id, res.body.reportPublicId);
    assert.strictEqual(res.body.id, res.body.reportId);
    assert.match(res.body.id, /^rpt_[A-Za-z0-9_-]{22}$/);
  } finally {
    delete process.env.AI_ANALYSIS_ENABLED;
  }
});
