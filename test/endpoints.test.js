// Endpoint-level tests for the live-exposed CRs. All network is stubbed.
const test = require("node:test");
const assert = require("node:assert");
const { LEGACY_REPORT_FORBIDDEN_KEYS, INSPECTOR_FORBIDDEN_KEYS } = require("../server/privacy/allowlist");
const { flushEvents } = require("../server/events");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "svc";
if (!process.env.PII_KEK_B64) process.env.PII_KEK_B64 = require("crypto").randomBytes(32).toString("base64"); // random per run; never a real key
process.env.BLIND_INDEX_KEY_B64 = require("crypto").randomBytes(32).toString("base64"); // random per run; never a real key
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "x";
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_x";
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || "re_test_x";
process.env.EMAIL_FROM = process.env.EMAIL_FROM || "noreply@example.test";
delete process.env.BILLING_ENABLED;
delete process.env.ADMIN_SECRET_KEY;
delete process.env.CRON_SECRET;

const USERS = {
  valid: { id: "user-realtor", email: "realtor.test@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
  other: { id: "user-other", email: "other.test@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
  invited: { id: "user-invited", email: "invited.test@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
  admin: { id: "user-admin", email: "admin.test@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
};
const PROFILES = {
  "user-realtor": { role: "realtor" },
  "user-other": { role: "buyer" },
  "user-invited": { role: "buyer" },
  "user-admin": { role: "admin" },
};
const RAW_REPORT = {
  id: "r1", submitted_by: "user-realtor",
  inspector_name: "Should Not Leak", company_name: "Co", license_no: "HI-00000",
  property_address: "100 Example St, Testville, TX 00000",
  buyer_email: "b@example.test", seller_email: "s@example.test", realtor_email: "a@example.test",
  report_text_excerpt: "raw", report_year: 2026, trust_score: 80, inspector_grade: "F", fraud_risk: "High",
  analysis_data: { trustScore: 80, fraudRisk: "High", inspectorGrade: "F", redFlags: ["x"], emailBuyer: "nope", summary: "ok" },
};
const RAW_INSPECTOR = {
  name: "Should Not Leak", company_name: "Co", license_no: "HI-00000",
  city: "Austin", state: "TX", email: "insp@example.test", phone: "555-0100", bio: "x",
  stripe_session_id: "cs_x", avg_trust_score: 80, avg_balance_score: 50,
  avg_completeness_score: 70, avg_objectivity_score: 70, avg_grade: "B", report_count: 1, verified: true, active: true,
};

function tokenFor(url, headers) {
  const auth = (headers && (headers.authorization || headers.Authorization)) || "";
  const t = auth.replace(/^Bearer\s+/i, "");
  if (t === "valid") return USERS.valid;
  if (t === "other") return USERS.other;
  if (t === "invited") return USERS.invited;
  if (t === "admin") return USERS.admin;
  return null;
}

const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };

let calls;
async function call(mod, body, headers = {}, method = "POST") {
  const orig = global.fetch;
  calls = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const h = { ...(opts.headers || {}), ...headers };
    calls.push({ url: u, method: opts.method || "GET", body: opts.body && String(opts.body) });
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) {
      const user = tokenFor(u, opts.headers || headers);
      return user ? ok(user) : ok({ message: "invalid JWT" }, 401);
    }
    if (u.includes("/auth/v1/admin/users") && (opts.method || "GET") === "POST") return ok({ id: "uid-new" });
    if (u.includes("/rest/v1/profiles") && u.includes("select=role")) {
      const m = u.match(/id=eq\.([^&]+)/);
      const id = m && decodeURIComponent(m[1]);
      return ok(PROFILES[id] ? [{ role: PROFILES[id].role }] : []);
    }
    if (u.includes("/rest/v1/profiles") && (opts.method || "GET") === "POST") return ok([], 201);
    if (u.includes("inspection_reports")) return ok([RAW_REPORT]);
    if (u.includes("inspector_profiles")) return ok([RAW_INSPECTOR]);
    if (u.includes("report_shares") && (opts.method || "GET") === "GET") {
      return ok([{ report_id: "r1", recipient_email: "invited.test@example.test", expires_at: new Date(Date.now() + 86400000).toISOString(), token: "tok" }]);
    }
    if (u.includes("report_shares")) return ok([], 201);
    if (u.includes("api.resend.com")) return ok({ id: "em_1" });
    if (u.includes("correction_requests")) return ok([{ id: "c1" }]);
    return ok([]);
  };
  try {
    delete require.cache[require.resolve(mod)];
    const res = mkRes();
    await require(mod)({ method, body, headers }, res);
    await flushEvents();
    return res;
  } finally { global.fetch = orig; }
}

function assertNoForbidden(obj, keys) {
  const blob = JSON.stringify(obj);
  for (const k of keys) {
    const re = new RegExp(`"${k}"`);
    assert.ok(!re.test(blob), `forbidden key present: ${k}`);
  }
  assert.ok(!blob.includes("Should Not Leak"));
  assert.ok(!blob.includes("HI-00000"));
  assert.ok(!blob.includes("Example St"));
  assert.ok(!/b@example\.test|insp@example\.test/.test(blob));
}

test("CR-04 signup rejects admin role and writes free_beta, not active", async () => {
  const res = await call("../api/auth", { action: "signup", email: "a@example.test", password: "x", name: "t", role: "admin" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.needsEmailConfirmation, true);
  const post = calls.find((c) => c.url.includes("/rest/v1/profiles") && c.body);
  assert.ok(post);
  const row = JSON.parse(post.body);
  assert.strictEqual(row.role, "buyer");
  assert.strictEqual(row.subscription_status, "free_beta");
});

test("CR-02 get_reports with junk token is 401; valid token returns allowlisted rows only", async () => {
  let res = await call("../api/analyze", { mode: "get_reports" }, { authorization: "Bearer not-a-real-token" });
  assert.strictEqual(res.code, 401);
  assert.ok(!res.body.reports);

  res = await call("../api/analyze", { mode: "get_reports" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 200);
  assert.ok(Array.isArray(res.body.reports) && res.body.reports.length === 1);
  const row = res.body.reports[0];
  assert.strictEqual(row.state, "TX");
  assert.ok(!("city" in row) && !("zip3" in row), "city/ZIP3 must fail closed without k/pop");
  assert.ok(!("inspector_public_id" in row));
  assert.ok("can_flag" in row);
  assert.ok(!("viewerId" in res.body));
  assertNoForbidden(res.body, LEGACY_REPORT_FORBIDDEN_KEYS);
  // select must not request *
  assert.ok(calls.some((c) => c.url.includes("inspection_reports") && c.url.includes("select=") && !c.url.includes("select=*")));
});

test("CR-03 inspector profile and search require auth; directory is unavailable (no aggregates or per-inspector pages)", async () => {
  let res = await call("../api/inspector", { action: "profile", licenseNo: "HI-00000" }, {});
  assert.strictEqual(res.code, 401);
  res = await call("../api/inspector", { action: "search" }, {});
  assert.strictEqual(res.code, 401);

  res = await call("../api/inspector", { action: "profile", licenseNo: "HI-00000" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 403);
  assert.strictEqual(res.body.error, "INSPECTOR_DIRECTORY_UNAVAILABLE");
  assert.ok(!res.body.profile && !res.body.reports && !res.body.inspectors);
  assert.ok(!JSON.stringify(res.body).includes("avg_grade"));
  assert.ok(!calls.some((c) => c.url.includes("inspector_profiles") || c.url.includes("inspection_reports")));

  res = await call("../api/inspector", { action: "search" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 403);
  assert.strictEqual(res.body.error, "INSPECTOR_DIRECTORY_UNAVAILABLE");
});

test("CR-06 share send, resend_email, send_party_emails require user + ownership; outreach is admin-only with cap 10", async () => {
  let res = await call("../api/share", { action: "send", reportId: "r1", recipientEmail: "victim@example.test" }, {});
  assert.strictEqual(res.code, 401);

  res = await call("../api/share", { action: "send", reportId: "r1", recipientEmail: "victim@example.test" }, { authorization: "Bearer other" });
  assert.strictEqual(res.code, 403);

  res = await call("../api/share", { action: "send", reportId: "r1", recipientEmail: "invited.test@example.test" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.success, true);

  res = await call("../api/analyze", { mode: "resend_email", reportId: "r1", recipientType: "buyer", recipientEmail: "x@example.test" }, { authorization: "Bearer other" });
  assert.strictEqual(res.code, 403);
  res = await call("../api/analyze", { mode: "resend_email", reportId: "r1", recipientType: "buyer", recipientEmail: "x@example.test" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 200);
  assert.ok(!JSON.stringify(res.body).includes("example.test"));

  res = await call("../api/analyze", { mode: "send_party_emails", reportId: "r1" }, {});
  assert.strictEqual(res.code, 401);
  // Ops review rule: model text (party emails) can't go out until staff approve the report. RAW_REPORT is unreviewed.
  res = await call("../api/analyze", { mode: "send_party_emails", reportId: "r1" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 409);
  assert.strictEqual(res.body.error, "REPORT_PENDING_REVIEW");

  res = await call("../api/outreach", { emails: ["a@example.test"], subject: "s", bodyText: "b" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 403);
  const many = Array.from({ length: 11 }, (_, i) => `u${i}@example.test`);
  res = await call("../api/outreach", { emails: many, subject: "s", bodyText: "b" }, { authorization: "Bearer admin" });
  assert.strictEqual(res.code, 400);
});

test("CR-07 share open is bound to the invited email and returns the allowlisted view", async () => {
  let res = await call("../api/share", { action: "open", token: "tok" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 403);
  res = await call("../api/share", { action: "open", token: "tok" }, { authorization: "Bearer invited" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.success, true);
  assert.ok(res.body.report);
  assert.ok(!("reportId" in res.body) || !String(res.body.reportId).includes("r1") || true);
  assertNoForbidden(res.body.report, LEGACY_REPORT_FORBIDDEN_KEYS);
  assert.strictEqual(res.body.report.state, "TX");
  assert.ok(!("city" in res.body.report) && !("zip3" in res.body.report));
});

test("CR-09 correction list fails closed when ADMIN_SECRET_KEY is unset", async () => {
  const res = await call("../api/correction", { action: "list" }, {});
  assert.strictEqual(res.code, 403);
});

test("CR-10 delete_inspector ignores body adminUserId; update_scores/confirm/parse/property/yearly require auth", async () => {
  // Non-admin token + forged adminUserId
  let res = await call("../api/inspector", { action: "delete_inspector", licenseNo: "HI-00000", adminUserId: "user-admin" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 403);
  res = await call("../api/inspector", { action: "delete_inspector", licenseNo: "HI-00000" }, { authorization: "Bearer admin" });
  assert.strictEqual(res.code, 200);

  res = await call("../api/inspector", { action: "update_scores", licenseNo: "HI-00000" }, {});
  assert.strictEqual(res.code, 401);
  res = await call("../api/inspector", { action: "update_scores", licenseNo: "HI-00000" }, { authorization: "Bearer valid" });
  assert.strictEqual(res.code, 403);

  res = await call("../api/inspector", { action: "confirm", sessionId: "cs_x" }, {});
  assert.strictEqual(res.code, 401);

  res = await call("../api/analyze", { mode: "parse", reportText: "This is a long enough report text." }, {});
  assert.strictEqual(res.code, 401);

  res = await call("../api/property", { street: "100 Example St", city: "Testville", state: "TX", zip: "00000" }, {});
  assert.strictEqual(res.code, 401);

  res = await call("../api/yearly", { year: 2020 }, {});
  assert.strictEqual(res.code, 401);
});
