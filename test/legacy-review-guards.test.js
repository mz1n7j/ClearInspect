// Legacy-row guards: review_approve/review_reject vs analysis_archive_enc, and the identity gate in server/privacy/views.js
// (vault {} / no known identity and no reviewed_at => model output withheld from non-staff views and party emails).
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) process.env[k] = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local"; process.env.SUPABASE_SERVICE_KEY = "svc"; process.env.RESEND_API_KEY = "re_test_x"; process.env.EMAIL_FROM = "noreply@example.test";
const { encryptField, publicId } = require("../server/privacy/crypto");
const views = require("../server/privacy/views");

const INTERNAL = "55555555-0000-4000-8000-000000000005";
const PUBLIC = publicId("rpt", INTERNAL);
const ARCHIVE = { v: 1, ct: "QQ==", iv: "QQ==", tag: "QQ==", wdek: "QQ==", wiv: "QQ==", wtag: "QQ==" }; // opaque sentinel
const aadP = (id) => "inspection_reports:" + id + ":pii";
const aadA = (id) => "inspection_reports:" + id + ":analysis";
const vaultOf = (o) => encryptField(JSON.stringify(o), aadP(INTERNAL));
const ANALYSIS = { summary: "Moderate roof wear observed.", notableIssues: [{ item: "Roof flashing", severity: "major", recommendation: "Repair" }], strengths: ["Clear photos"], trustScore: 77 };
const mkRow = (over = {}) => ({
  id: INTERNAL, public_id: PUBLIC, review_status: "pending", status: "complete", submitted_by: "u-owner", state: "TX", report_year: 2026,
  analysis_data: ANALYSIS, analysis_enc: null, analysis_archive_enc: ARCHIVE, report_text_excerpt: null, legal_hold: false,
  pii_enc: vaultOf({ inspectorName: "Quillon Fernsby", propertyAddress: "742 Evergreen Terrace, Springfield, TX 78701" }), reviewed_at: null, ...over,
});

function mkRes() { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; }
function install({ role = "admin", userId = "u-admin", reports = [] } = {}) {
  const calls = []; const audit = [];
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url)); const m = opts.method || "GET";
    calls.push({ u, m, body: opts.body ? String(opts.body) : "" });
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) return ok({ id: userId, email: role + "@example.test" });
    if (u.includes("/rest/v1/profiles")) return ok([{ role }]);
    if (u.includes("/rest/v1/audit_log") && m === "POST") { audit.push(JSON.parse(opts.body || "{}")); return ok(undefined, 201); }
    if (u.includes("api.resend.com")) return ok({ id: "em" });
    if (u.includes("report_shares")) return ok(m === "GET" ? [] : [{ token: "t" }], m === "GET" ? 200 : 201);
    if (u.includes("email_sends")) return ok([], 201);
    if (u.includes("/rest/v1/inspection_reports") && m === "PATCH") {
      const id = (u.match(/[?&]id=eq\.([^&]+)/) || [])[1];
      const hit = reports.filter((r) => !id || r.id === id); hit.forEach((r) => Object.assign(r, JSON.parse(opts.body || "{}")));
      return ok(hit);
    }
    if (u.includes("/rest/v1/inspection_reports")) {
      const byPid = u.match(/public_id=eq\.([^&]+)/); const byId = u.match(/[?&]id=eq\.([^&]+)/);
      let rows = reports.slice();
      if (byPid) rows = rows.filter((r) => r.public_id === byPid[1]); else if (byId) rows = rows.filter((r) => r.id === byId[1]);
      return ok(JSON.parse(JSON.stringify(rows)));
    }
    return ok([]);
  };
  return { calls, audit };
}
async function call(mod, body, token) {
  delete require.cache[require.resolve(mod)];
  const res = mkRes();
  await require(mod)({ method: "POST", body, headers: { authorization: "Bearer " + token } }, res);
  return res;
}
const patchesTo = (calls) => calls.filter((c) => c.m === "PATCH" && c.u.includes("inspection_reports"));

test("review_approve refuses a pending row with an empty analysis_enc (409), even with a reviewer-supplied body, and writes nothing", async () => {
  for (const empty of [null, {}, "", "null"]) {
    const row = mkRow({ analysis_enc: empty }); const before = JSON.stringify(row);
    const { calls, audit } = install({ reports: [row] });
    for (const body of [{ mode: "review_approve", reportId: PUBLIC }, { mode: "review_approve", reportId: PUBLIC, analysis: { summary: "Reviewer typed this." } }]) {
      const res = await call("../api/analyze", body, "t");
      assert.strictEqual(res.code, 409, JSON.stringify(res.body));
      assert.strictEqual(res.body.error, "NO_ANALYSIS");
    }
    assert.strictEqual(patchesTo(calls).length, 0);
    assert.strictEqual(audit.filter((a) => a.action === "review_approve").length, 0, "no approve audit row");
    assert.strictEqual(JSON.stringify(row), before, "row untouched");
  }
});

test("review_approve and review_reject never null or overwrite analysis_archive_enc", async () => {
  const row = mkRow({ analysis_data: null, analysis_enc: encryptField(JSON.stringify(ANALYSIS), aadA(INTERNAL)) });
  const { calls } = install({ reports: [row] });
  let res = await call("../api/analyze", { mode: "review_approve", reportId: PUBLIC }, "t");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(row.review_status, "approved"); assert.strictEqual(row.analysis_enc, null);
  assert.deepStrictEqual(row.analysis_archive_enc, ARCHIVE);
  Object.assign(row, { review_status: "pending", analysis_enc: encryptField(JSON.stringify(ANALYSIS), aadA(INTERNAL)) });
  res = await call("../api/analyze", { mode: "review_reject", reportId: PUBLIC }, "t");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(row.review_status, "rejected"); assert.strictEqual(row.analysis_enc, null);
  assert.deepStrictEqual(row.analysis_archive_enc, ARCHIVE);
  for (const p of patchesTo(calls)) assert.ok(!("analysis_archive_enc" in JSON.parse(p.body)), "PATCH body never carries the archive column");
  assert.ok(patchesTo(calls).length >= 2);
});

test("identity gate: approved row, vault {} and no reviewed_at => model output withheld from non-staff views; reviewed_at or known identity lifts it", () => {
  const MODEL = ["summary", "findings", "analysis", "analysis_data", "completeness_flags"];
  const approved = (over) => mkRow({ review_status: "approved", ...over });
  const shown = (v) => MODEL.some((k) => k in v) ;
  // empty vault, no reviewed_at
  let v = views.toReportView(approved({ pii_enc: vaultOf({}) }), { isOwner: true });
  assert.ok(!shown(v), "vault {} + no reviewed_at: withheld"); assert.ok(!("published_at" in v));
  // no vault at all and no plaintext identity
  v = views.toReportView(approved({ pii_enc: null }), { isOwner: true });
  assert.ok(!shown(v), "no identity known: withheld");
  // vault present but only empty values
  v = views.toReportView(approved({ pii_enc: vaultOf({ inspectorName: "", licenseNo: "" }) }), { isOwner: true });
  assert.ok(!shown(v));
  // staff review on record lifts the gate (text was read by staff)
  v = views.toReportView(approved({ pii_enc: vaultOf({}), reviewed_at: "2026-12-14T00:00:00Z" }), { isOwner: true });
  assert.ok(v.analysis && v.analysis.summary, "reviewed_at present: shown");
  // identity known: behaves as before
  v = views.toReportView(approved({ reviewed_at: null }), { isOwner: true });
  assert.ok(v.analysis && v.analysis.summary, "known identity: shown");
  // gate reasons
  assert.deepStrictEqual(views.gateApprovedAnalysis(approved({ pii_enc: vaultOf({}) })), { ok: false, reason: "identity" });
  assert.strictEqual(views.gateApprovedAnalysis(approved({ pii_enc: { v: 1, ct: "AA", iv: "AA", tag: "AA", wdek: "AA", wiv: "AA", wtag: "AA" } })).reason, "vault");
  assert.strictEqual(views.gateApprovedAnalysis(approved({})).ok, true);
  // plaintext legacy identity columns count as known identity
  assert.strictEqual(views.gateApprovedAnalysis(approved({ pii_enc: vaultOf({}), inspector_name: "Quillon Fernsby" })).reason, "identity", "vault {} is withheld even if a legacy column exists");
  assert.strictEqual(views.gateApprovedAnalysis(approved({ pii_enc: null, inspector_name: "Quillon Fernsby" })).ok, true);
});

test("identity gate: staff views are unaffected", () => {
  const v = views.toReportView(mkRow({ review_status: "approved", pii_enc: vaultOf({}) }), { staff: true });
  assert.ok(v.analysis || v.summary || v.analysis_data, "staff still see model output");
});

test("identity gate: send_party_emails sends nothing (422) for an approved row with no identity and no reviewed_at", async () => {
  const row = mkRow({ review_status: "approved", pii_enc: vaultOf({ buyerEmail: "" }), buyer_email: "buyer.test@example.test", submitted_by: "u-owner" });
  // vault {} apart from an empty value; the plaintext buyer column alone gives known identity, so force the empty case:
  row.buyer_email = null;
  const { calls } = install({ role: "admin", userId: "u-admin", reports: [row] });
  let res = await call("../api/analyze", { mode: "send_party_emails", reportId: PUBLIC }, "t");
  assert.strictEqual(res.code, 422, JSON.stringify(res.body));
  assert.strictEqual(res.body.code, "PARTY_EMAIL_NOT_PUBLISHABLE");
  assert.ok(!calls.some((c) => c.u.includes("api.resend.com")));
  row.reviewed_at = "2026-12-14T00:00:00Z";
  res = await call("../api/analyze", { mode: "send_party_emails", reportId: PUBLIC }, "t");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
});

test("sbPatch refuses analysis_archive_enc, analysis_archived_at and analysis_archive_handled_at: review_approve/reject never send them", async () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "../api/analyze.js"), "utf8");
  const guard = src.slice(src.indexOf("async function sbPatch"), src.indexOf("async function sbPatch") + 1200);
  for (const k of ["analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at"]) assert.ok(guard.includes('"' + k + '"'), "sbPatch guard lists " + k);
  const row = mkRow({ analysis_data: null, analysis_enc: encryptField(JSON.stringify(ANALYSIS), aadA(INTERNAL)), analysis_archived_at: "2026-12-01T00:00:00Z", analysis_archive_handled_at: null });
  const { calls } = install({ reports: [row] });
  await call("../api/analyze", { mode: "review_approve", reportId: PUBLIC }, "t");
  Object.assign(row, { review_status: "pending", analysis_enc: encryptField(JSON.stringify(ANALYSIS), aadA(INTERNAL)) });
  await call("../api/analyze", { mode: "review_reject", reportId: PUBLIC }, "t");
  for (const p of patchesTo(calls)) for (const k of ["analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at"]) assert.ok(!(k in JSON.parse(p.body)), k);
  assert.strictEqual(row.analysis_archived_at, "2026-12-01T00:00:00Z");
});
