// P0 server-authz hotfix tests. All network is stubbed; fixtures are synthetic (no real people/addresses).
const test = require("node:test");
const assert = require("node:assert");

process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.PII_KEK_B64 = require("crypto").randomBytes(32).toString("base64"); // random per run; never a real key
process.env.BLIND_INDEX_KEY_B64 = require("crypto").randomBytes(32).toString("base64"); // random per run; never a real key
process.env.ANTHROPIC_API_KEY = "anthropic-test";
process.env.RESEND_API_KEY = "re_test";
process.env.EMAIL_FROM = "noreply@example.test";
process.env.ATTOM_API_KEY = "attom-test";
delete process.env.CRON_SECRET;
delete process.env.ADMIN_SECRET_KEY;
delete process.env.AI_ANALYSIS_ENABLED;

const { FORBIDDEN_USER_REPORT_KEYS, getBearer, safeSignupRole } = require("../server/authz");

const USERS = {
  owner: { id: "u-owner", email: "owner@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
  other: { id: "u-other", email: "other@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
  invited: { id: "u-invited", email: "invited@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
  admin: { id: "u-admin", email: "admin@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
};
const ROLES = { "u-owner": "realtor", "u-other": "buyer", "u-invited": "buyer", "u-admin": "admin" };
const mkReport = (id, submitted_by) => ({
  id, public_id: `rpt_${id}`, submitted_by, status: "complete", created_at: "2026-01-02T00:00:00Z", report_year: 2026,
  inspector_name: "Fictional Inspector", company_name: "Fictional Co", license_no: "TEST-0000",
  property_address: "1 Example Way, Testville, TX 00000", buyer_email: "b@example.test",
  seller_email: "s@example.test", realtor_email: "r@example.test", report_text_excerpt: "raw text",
  report_photos: [{ path: "x" }], inspection_date: "2026-01-01",
  trust_score: 61, balance_score: 40, fraud_risk: "High", inspector_grade: "F",
  analysis_data: { trustScore: 61, fraudRisk: "High", inspectorGrade: "F", redFlags: ["x"], summary: "Synthetic summary.", emailBuyer: "draft" },
});
const REPORTS = [mkReport("r-own", "u-owner"), mkReport("r-foreign", "u-other")];

let calls = [];
function installFetch() {
  calls = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url); const method = opts.method || "GET";
    calls.push({ url: u, method, body: opts.body ? String(opts.body) : "" });
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.endsWith("/auth/v1/user")) {
      const t = String(opts.headers?.Authorization || "").replace(/^Bearer /, "");
      return USERS[t] ? ok(USERS[t]) : ok({ msg: "invalid JWT" }, 401);
    }
    if (u.includes("/rest/v1/profiles") && u.includes("select=role")) {
      const id = decodeURIComponent((u.match(/id=eq\.([^&]+)/) || [])[1] || "");
      return ok(ROLES[id] ? [{ role: ROLES[id] }] : []);
    }
    if (u.includes("/rest/v1/inspection_reports")) {
      const id = decodeURIComponent((u.match(/[?&]id=eq\.([^&]+)/) || [])[1] || "");
      const sub = decodeURIComponent((u.match(/submitted_by=eq\.([^&]+)/) || [])[1] || "");
      let rows = REPORTS;
      if (id) rows = rows.filter(r => r.id === id);
      if (sub) rows = rows.filter(r => r.submitted_by === sub);
      return ok(rows);
    }
    if (u.includes("/rest/v1/report_shares") && method === "GET") {
      return ok([{ report_id: "r-own", recipient_email: "invited@example.test", token: "tok", expires_at: new Date(Date.now() + 864e5).toISOString() }]);
    }
    if (u.includes("/rest/v1/")) return ok([], 201);
    if (u.includes("api.resend.com")) return ok({ id: "email" });
    if (u.includes("api.anthropic.com")) {
      const a = { trustScore: 55, fraudRisk: "High", inspectorGrade: "F", redFlags: ["synthetic"], balanceScore: 30, summary: "Synthetic analysis summary." };
      return ok({ content: [{ type: "text", text: JSON.stringify(a) }] });
    }
    return ok({});
  };
}
const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, removeHeader() {}, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; } }; return r; };
async function call(modPath, body, auth, method = "POST") {
  installFetch();
  const mod = require(modPath);
  const headers = auth === undefined ? {} : { authorization: auth };
  const res = mkRes();
  await mod({ method, headers, body }, res);
  return res;
}
const deepKeys = (o, acc = new Set()) => { if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { acc.add(k); deepKeys(v, acc); } return acc; };
const STAFF_ONLY = ["fraud_risk", "inspector_grade", "fraudRisk", "inspectorGrade", "redFlags"];

test("getBearer is strict", () => {
  assert.equal(getBearer({ headers: { authorization: "Bearer" } }), "");
  assert.equal(getBearer({ headers: { authorization: "Bearer " } }), "");
  assert.equal(getBearer({ headers: { authorization: "Basic abc" } }), "");
  assert.equal(getBearer({ headers: { authorization: "Bearer abc" } }), "abc");
});

for (const [label, auth] of [["no header", undefined], ["empty Bearer", "Bearer "], ["bare Bearer", "Bearer"], ["garbage", "Bearer not-a-jwt"], ["bogus JWT", "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig"]]) {
  test(`get_reports with ${label} -> 401, no rows`, async () => {
    const res = await call("../api/analyze.js", { mode: "get_reports" }, auth);
    assert.equal(res.code, 401);
    assert.ok(!res.body.reports);
    assert.ok(!calls.some(c => c.url.includes("inspection_reports")), "must not query reports before auth");
  });
}

test("non-admin get_reports: only own reports, allowlisted, no fraud/grade", async () => {
  const res = await call("../api/analyze.js", { mode: "get_reports", filterRisk: "High" }, "Bearer owner");
  assert.equal(res.code, 200);
  // Clients get public ids only (never the internal uuid). Owner `id` is the public_id so App.jsx String(r.id) matches badges.
  assert.deepEqual(res.body.reports.map(r => r.public_id), ["rpt_r-own"]);
  assert.ok(res.body.reports.every(r => r.id === r.public_id && r.id === "rpt_r-own"));
  assert.equal(res.body.viewerRole, "realtor");
  const keys = deepKeys(res.body.reports);
  for (const k of [...FORBIDDEN_USER_REPORT_KEYS, ...STAFF_ONLY, "emailBuyer"]) assert.ok(!keys.has(k), `leaked ${k}`);
  const q = calls.find(c => c.url.includes("inspection_reports"));
  assert.match(q.url, /submitted_by=eq\.u-owner/);
  assert.doesNotMatch(q.url, /review_status\.eq|or=\(/, "individual list is own-reports-only");
  assert.doesNotMatch(q.url, /fraud_risk/, "non-admins cannot filter by fraud risk");
  assert.equal(res.body.reports[0].state, "TX");
  assert.equal(res.body.reports[0].can_flag, true);
});

test("user who claims role=admin client-side gets no admin data", async () => {
  // Client-side claims (body role, localStorage it_s) are ignored; role comes from profiles.
  const res = await call("../api/analyze.js", { mode: "get_reports", role: "admin", viewerRole: "admin" }, "Bearer other");
  assert.equal(res.code, 200);
  assert.equal(res.body.viewerRole, "buyer");
  assert.deepEqual(res.body.reports.map(r => r.public_id), ["rpt_r-foreign"], "only the caller's own report");
  const keys = deepKeys(res.body.reports);
  for (const k of [...FORBIDDEN_USER_REPORT_KEYS, ...STAFF_ONLY]) assert.ok(!keys.has(k), `leaked ${k}`);
  assert.ok(!res.body.reports.some(r => r.public_id === "rpt_r-own"), "must not see another user's report");
});

test("DB-verified admin gets the staff view", async () => {
  const res = await call("../api/analyze.js", { mode: "get_reports" }, "Bearer admin");
  assert.equal(res.code, 200);
  assert.equal(res.body.reports.length, 2);
  assert.equal(res.body.reports[0].fraud_risk, "High");
  assert.ok(!("report_photos" in res.body.reports[0]));
});

test("yearly without/with wrong secret -> 401, no details, no DB access", async () => {
  for (const method of ["GET", "POST"]) {
    const res = await call("../api/yearly.js", {}, undefined, method);
    assert.equal(res.code, 401);
    assert.deepEqual(res.body, { error: "Unauthorized" });
    assert.equal(calls.length, 0);
  }
  process.env.CRON_SECRET = "cron-test";
  try {
    const res = await call("../api/yearly.js", {}, "Bearer wrong", "GET");
    assert.equal(res.code, 401);
    assert.deepEqual(res.body, { error: "Unauthorized" });
  } finally { delete process.env.CRON_SECRET; }
});

test("share send by non-owner -> 403; owner -> 200; HTML escaped", async () => {
  const deny = await call("../api/share.js", { action: "send", reportId: "r-own", recipientEmail: "x@example.test" }, "Bearer other");
  assert.equal(deny.code, 403);
  assert.ok(!calls.some(c => c.url.includes("api.resend.com")));
  const unauth = await call("../api/share.js", { action: "send", reportId: "r-own", recipientEmail: "x@example.test" }, "Bearer junk");
  assert.equal(unauth.code, 401);
  const okRes = await call("../api/share.js", { action: "send", reportId: "r-own", recipientEmail: "x@example.test", senderName: "<b>x</b>" }, "Bearer owner");
  assert.equal(okRes.code, 200);
  const mail = calls.find(c => c.url.includes("api.resend.com"));
  const html = JSON.parse(mail.body).html;
  // Pipeline hardening escapes (or omits) user-supplied names; raw HTML must never reach the email.
  assert.ok(!html.includes("<b>x</b>"));
});

test("share open is bound to the invited email and allowlisted", async () => {
  const wrong = await call("../api/share.js", { action: "verify", token: "tok" }, "Bearer other");
  assert.equal(wrong.code, 403);
  const right = await call("../api/share.js", { action: "verify", token: "tok" }, "Bearer invited");
  assert.equal(right.code, 200);
  const keys = deepKeys(right.body.report);
  for (const k of [...FORBIDDEN_USER_REPORT_KEYS, ...STAFF_ONLY, "submitted_by"]) assert.ok(!keys.has(k), `leaked ${k}`);
});

test("resend_email / send_party_emails: non-owner -> 403, bogus token -> 401", async () => {
  for (const mode of ["resend_email", "send_party_emails"]) {
    assert.equal((await call("../api/analyze.js", { mode, reportId: "r-own", recipientEmail: "x@example.test" }, "Bearer other")).code, 403);
    assert.equal((await call("../api/analyze.js", { mode, reportId: "r-own" }, "Bearer not-a-jwt")).code, 401);
  }
  // Pipeline hardening: party emails go out only after staff review; an unreviewed report is refused.
  const ok = await call("../api/analyze.js", { mode: "send_party_emails", reportId: "r-own" }, "Bearer owner");
  assert.equal(ok.code, 409);
  assert.ok(!calls.some(c => c.url.includes("api.resend.com")), "no email before review");
  for (const c of calls.filter(c => c.url.includes("api.resend.com"))) assert.doesNotMatch(c.body, /Grade|High/);
});

test("parse and property require a valid session", async () => {
  assert.equal((await call("../api/analyze.js", { mode: "parse", reportText: "x".repeat(50) }, "Bearer junk")).code, 401);
  assert.equal((await call("../api/property.js", { street: "1 Example Way" }, undefined)).code, 401);
});

test("inspector directory/profile: 401 anon, 403 non-admin; delete ignores body.adminUserId", async () => {
  assert.equal((await call("../api/inspector.js", { action: "search" }, undefined)).code, 401);
  assert.equal((await call("../api/inspector.js", { action: "search" }, "Bearer owner")).code, 403);
  assert.equal((await call("../api/inspector.js", { action: "profile", licenseNo: "TEST-0000" }, "Bearer owner")).code, 403);
  assert.equal((await call("../api/inspector.js", { action: "update_scores", licenseNo: "TEST-0000" }, "Bearer owner")).code, 403);
  assert.equal((await call("../api/inspector.js", { action: "confirm", sessionId: "cs_test" }, undefined)).code, 401);
  const del = await call("../api/inspector.js", { action: "delete_inspector", licenseNo: "TEST-0000", adminUserId: "u-admin" }, "Bearer owner");
  assert.equal(del.code, 403);
  assert.ok(!calls.some(c => c.method === "DELETE"));
});

test("outreach is admin-only", async () => {
  const res = await call("../api/outreach.js", { emails: ["a@example.test"], subject: "s", bodyText: "b" }, "Bearer owner");
  assert.equal(res.code, 403);
  assert.ok(!calls.some(c => c.url.includes("api.resend.com")));
});

test("signup cannot self-assign admin", async () => {
  assert.equal(safeSignupRole("admin"), "buyer");
  assert.equal(safeSignupRole("dispute_analyst"), "buyer");
  assert.equal(safeSignupRole("realtor"), "realtor");
  const res = await call("../api/auth.js", { action: "signup", email: "n@example.test", password: "pw-test-123", role: "admin" });
  const prof = calls.find(c => c.url.endsWith("/rest/v1/profiles") && c.method === "POST");
  assert.equal(JSON.parse(prof.body).role, "buyer");
  assert.equal(res.code === undefined || res.code === 200, true);
});

test("disputes 'active' hides grade overlay from non-staff; correction admin routes fail closed without ADMIN_SECRET_KEY", async () => {
  const d = await call("../api/disputes.js", { action: "active" }, "Bearer owner");
  assert.deepEqual(d.body.modifiedGrades, {});
  const c = await call("../api/correction.js", { action: "list" }, undefined);
  assert.equal(c.code, 403);
});

test("error responses on touched routes carry no details/stack", async () => {
  global.fetch = async () => { throw new Error("SECRET internal detail"); };
  const res = mkRes();
  await require("../api/inspector.js")({ method: "POST", headers: { authorization: "Bearer admin" }, body: { action: "delete_inspector", licenseNo: "x" } }, res);
  assert.ok(!JSON.stringify(res.body).includes("SECRET"));
});

test("analyze response to a non-admin uploader carries no fraud risk / grade / red flags", async () => {
  process.env.AI_ANALYSIS_ENABLED = "true";
  let res;
  try { res = await call("../api/analyze.js", { mode: "analyze", reportText: "Synthetic report text. ".repeat(20) }, "Bearer owner"); }
  finally { delete process.env.AI_ANALYSIS_ENABLED; }
  // Pipeline hardening: model output is never returned unreviewed (and ingest fails closed without
  // privacy keys), so whatever the uploader gets back must carry no staff-only field.
  const keys = deepKeys(res.body);
  for (const k of STAFF_ONLY) assert.ok(!keys.has(k), `leaked ${k}`);
  assert.notEqual(res.code, 500);
});

for (const val of [undefined, "", "false", "TRUE", "1", "yes"]) {
  test(`AI_ANALYSIS_ENABLED=${JSON.stringify(val)}: analyze/parse make no model call and store nothing`, async () => {
    if (val === undefined) delete process.env.AI_ANALYSIS_ENABLED; else process.env.AI_ANALYSIS_ENABLED = val;
    try {
      const a = await call("../api/analyze.js", { mode: "analyze", reportText: "Synthetic report text. ".repeat(20), propertyAddress: "1 Example Way, Testville, TX 00000", buyerEmail: "b@example.test" }, "Bearer owner");
      assert.equal(a.code, 503);
      assert.equal(a.body.aiAnalysis, "disabled");
      assert.equal(a.body.stored, false);
      assert.ok(a.body.error && a.body.message);
      assert.ok(!a.body.analysis && !a.body.reportId);
      assert.ok(!calls.some(c => c.url.includes("anthropic")), "no outbound model call");
      assert.ok(!calls.some(c => c.method !== "GET" && c.url.includes("/rest/v1/")), "no DB writes");
      assert.ok(!calls.some(c => c.url.includes("attomdata") || c.url.includes("api.resend.com")));

      const p = await call("../api/analyze.js", { mode: "parse", reportText: "Synthetic report text. ".repeat(20) }, "Bearer owner");
      assert.equal(p.code, 200);
      assert.equal(p.body.aiAnalysis, "disabled");
      assert.ok(Object.values(p.body.parsed).every(v => v === ""));
      assert.ok(!calls.some(c => c.url.includes("anthropic") || c.url.includes("data.texas.gov")));
    } finally { delete process.env.AI_ANALYSIS_ENABLED; }
  });
}

test("AI flag off still requires auth first", async () => {
  assert.equal((await call("../api/analyze.js", { mode: "analyze", reportText: "x".repeat(50) }, "Bearer junk")).code, 401);
});
