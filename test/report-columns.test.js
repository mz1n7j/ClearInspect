// Hotfix: inspection_reports selects must only name pre-migration-0001 columns, and the legacy view must carry
// analysis_data + created_at (what the live frontend reads). All network is stubbed; PostgREST is emulated.
const test = require("node:test");
const assert = require("node:assert");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "svc";
delete process.env.BILLING_ENABLED;

// Every column the app writes to inspection_reports (analyze insert + completion patch) plus id/created_at.
// year_built / property_type exist only on published_reports (db/migrations/0001_privacy_foundation.sql).
const PRE_0001_COLS = new Set([
  "id", "created_at", "inspector_name", "company_name", "license_no", "property_address", "inspection_date",
  "submitted_by", "buyer_email", "seller_email", "realtor_email", "report_photos", "status", "report_year",
  "report_text_excerpt", "retention_until", "trust_score", "fraud_risk", "balance_score", "inspector_grade",
  "completeness_score", "technical_score", "objectivity_score", "analysis_data", "completed_at",
]);
const USERS = { owner: { id: "user-owner", email: "owner.test@example.test" }, invited: { id: "user-inv", email: "invited.test@example.test" }, admin: { id: "user-admin", email: "admin.test@example.test" } };
const ROLES = { "user-owner": "realtor", "user-inv": "buyer", "user-admin": "admin" };
const ROW = {
  id: "r1", submitted_by: "user-owner", status: "complete", created_at: "2026-03-04T05:06:07Z", inspection_date: "2026-03-01",
  inspector_name: "Zed Fictitious", license_no: "ZZ-00000", property_address: "1 Nowhere Ln, Testville, TX 00000",
  buyer_email: "b@example.test", report_year: 2026, trust_score: 70, inspector_grade: "F", fraud_risk: "High",
  analysis_data: { trustScore: 70, summary: "Synthetic summary.", fraudRisk: "High", inspectorGrade: "F", redFlags: ["x"],
    emailBuyer: "draft", dealBreakers: [{ item: "Roof", severity: "critical" }] },
};

let calls, logs;
async function call(mod, body, token, { profileStatus = 201 } = {}) {
  const orig = global.fetch, origErr = console.error;
  calls = []; logs = [];
  console.error = (...a) => logs.push(a.map(String).join(" "));
  global.fetch = async (url, opts = {}) => {
    const u = String(url), method = opts.method || "GET";
    calls.push({ url: u, method, body: opts.body && String(opts.body) });
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) {
      const t = String((opts.headers || {}).Authorization || (opts.headers || {}).authorization || "").replace(/^Bearer\s+/i, "");
      return USERS[t] ? ok(USERS[t]) : ok({ message: "invalid JWT" }, 401);
    }
    if (u.includes("/auth/v1/admin/users") && method === "POST") return ok({ id: "11111111-1111-4111-8111-111111111111" });
    if (u.includes("/rest/v1/profiles") && method === "POST") {
      return profileStatus < 400 ? ok([], profileStatus)
        : ok({ code: "23514", message: 'new row violates check constraint; Failing row contains (x, signup.test@example.test, free_beta)' }, profileStatus);
    }
    if (u.includes("/rest/v1/profiles")) { const m = u.match(/id=eq\.([^&]+)/); const id = m && decodeURIComponent(m[1]); return ok(ROLES[id] ? [{ role: ROLES[id] }] : []); }
    if (u.includes("report_shares") && method === "GET") return ok([{ report_id: "r1", recipient_email: USERS.invited.email, expires_at: new Date(Date.now() + 864e5).toISOString(), token: "tok" }]);
    if (u.includes("/rest/v1/inspection_reports")) {
      const sel = (u.match(/[?&]select=([^&]+)/) || [])[1];
      if (sel && sel !== "*") {
        const bad = decodeURIComponent(sel).split(",").filter((c) => !PRE_0001_COLS.has(c.trim()));
        if (bad.length) return ok({ code: "42703", message: `column inspection_reports.${bad[0]} does not exist` }, 400);
      }
      return ok([{ ...ROW }]);
    }
    return ok([]);
  };
  try {
    delete require.cache[require.resolve(mod)];
    const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; } };
    await require(mod)({ method: "POST", body, headers: token ? { authorization: `Bearer ${token}` } : {} }, r);
    return r;
  } finally { global.fetch = orig; console.error = origErr; }
}

const selects = () => calls.filter((c) => c.url.includes("/rest/v1/inspection_reports") && c.url.includes("select="));
const STAFF_OR_DRAFT = /fraud|inspector_?grade|inspectorGrade|redFlags|emailBuyer|emailSeller|emailRealtor/i;

test("get_reports (non-admin and admin) selects only pre-0001 columns and returns the owner's report with analysis_data + created_at", async () => {
  let res = await call("../api/analyze", { mode: "get_reports" }, "owner");
  assert.strictEqual(res.code, 200);
  for (const c of selects()) assert.doesNotMatch(c.url, /year_built|property_type/);
  assert.strictEqual(res.body.reports.length, 1, "PostgREST 400 would have produced zero reports");
  const r = res.body.reports[0];
  assert.strictEqual(r.analysis_data.summary, "Synthetic summary.");
  assert.deepStrictEqual(r.analysis_data, r.analysis, "analysis_data is the same allowlisted analysis");
  assert.strictEqual(r.created_at, "2026-03-01", "created_at falls back to inspection_date when unpublished");
  assert.ok(!STAFF_OR_DRAFT.test(JSON.stringify(r)), "no staff-only or email-draft keys for non-admins");
  assert.ok(!/Fictitious|ZZ-00000|Nowhere|example\.test/.test(JSON.stringify(res.body)));

  res = await call("../api/analyze", { mode: "get_reports" }, "admin");
  assert.strictEqual(res.code, 200);
  for (const c of selects()) assert.doesNotMatch(c.url, /year_built|property_type/);
  assert.strictEqual(res.body.reports.length, 1);
});

test("share open selects only pre-0001 columns and returns the report (not 'not found') with analysis_data + created_at", async () => {
  const res = await call("../api/share", { action: "open", token: "tok" }, "invited");
  assert.strictEqual(res.code, 200);
  for (const c of selects()) assert.doesNotMatch(c.url, /year_built|property_type/);
  assert.ok(res.body.report && res.body.report.analysis_data);
  assert.strictEqual(res.body.report.analysis_data.summary, "Synthetic summary.");
  assert.ok(res.body.report.created_at);
  assert.ok(!STAFF_OR_DRAFT.test(JSON.stringify(res.body.report)));
});

test("toLegacyReportView: analysis_data is allowlisted; created_at prefers published_at, then inspection_date, then created_at", () => {
  const { toLegacyReportView, STAFF_ONLY_KEYS } = require("../server/privacy/allowlist");
  const out = toLegacyReportView({ ...ROW, published_at: "2026-04-01T00:00:00Z" });
  assert.strictEqual(out.created_at, "2026-04-01T00:00:00Z");
  for (const k of [...STAFF_ONLY_KEYS, "emailBuyer", "emailSeller", "emailRealtor"]) assert.ok(!(k in out.analysis_data), k);
  assert.strictEqual(toLegacyReportView({ ...ROW, inspection_date: null }).created_at, "2026-03-04T05:06:07Z");
  assert.ok(!("created_at" in toLegacyReportView({ ...ROW, inspection_date: null, created_at: null })));
  assert.ok(!("analysis_data" in toLegacyReportView({ ...ROW, analysis_data: null })));
});

test("signup: a rejected profile insert (e.g. subscription_status CHECK) is logged with status/code only, never the email", async () => {
  const res = await call("../api/auth", { action: "signup", email: "signup.test@example.test", password: "x", name: "t", role: "buyer" }, null, { profileStatus: 400 });
  assert.strictEqual(res.code, 200);
  const line = logs.find((l) => l.includes("signup profile insert failed"));
  assert.ok(line, "insert failure must be logged");
  assert.match(line, /"status":400/);
  assert.match(line, /"code":"23514"/);
  assert.ok(!logs.join("\n").includes("example.test"), "no email in logs");

  const okRes = await call("../api/auth", { action: "signup", email: "signup.test@example.test", password: "x", name: "t", role: "buyer" });
  assert.strictEqual(okRes.code, 200);
  assert.ok(!logs.some((l) => l.includes("signup profile insert failed")));
});
