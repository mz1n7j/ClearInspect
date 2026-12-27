// Mutation-gap coverage for hotfix/at-rest-limits-and-email-confirm-v2. Synthetic data only; network stubbed.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");

for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) process.env[k] = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local"; process.env.SUPABASE_SERVICE_KEY = "svc"; process.env.RESEND_API_KEY = "re_test_x"; process.env.EMAIL_FROM = "noreply@example.test";
const { encryptField, publicId } = require("../server/privacy/crypto");
const atRest = require("../server/privacy/atRest");
const allowlist = require("../server/privacy/allowlist");
const views = require("../server/privacy/views");
const rl = require("../server/rateLimit");

const INTERNAL = "55555555-0000-4000-8000-000000000005";
const PUBLIC = publicId("rpt", INTERNAL);
const ANALYSIS = { summary: "Moderate roof wear observed.", notableIssues: [{ item: "Roof flashing", severity: "major", recommendation: "Repair" }], strengths: ["Clear photos"] };
const ARCHIVE = { v: 1, ct: "QQ==", iv: "QQ==", tag: "QQ==", wdek: "QQ==", wiv: "QQ==", wtag: "QQ==" };
const mkRow = (over = {}) => ({
  id: INTERNAL, public_id: PUBLIC, review_status: "pending", status: "complete", submitted_by: "u-owner", state: "TX", report_year: 2026,
  analysis_data: null, analysis_enc: encryptField(JSON.stringify(ANALYSIS), "inspection_reports:" + INTERNAL + ":analysis"),
  analysis_archive_enc: ARCHIVE, analysis_archived_at: "2026-12-01T00:00:00Z", analysis_archive_handled_at: null, report_text_excerpt: null, legal_hold: false,
  pii_enc: encryptField(JSON.stringify({ inspectorName: "Quillon Fernsby", buyerEmail: "owner@example.test" }), "inspection_reports:" + INTERNAL + ":pii"), reviewed_at: null, ...over,
});
function mkRes() { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; }
function install({ role = "admin", userId = "u-admin", reports = [], rateLimitStatus = 200 } = {}) {
  const calls = []; const audit = [];
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url)); const m = opts.method || "GET";
    calls.push({ u, m, body: opts.body ? String(opts.body) : "" });
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/rest/v1/api_rate_limits") || u.includes("/rest/v1/ai_spend_daily")) {
      if (rateLimitStatus !== 200) return ok({ message: "relation does not exist" }, rateLimitStatus);
      return ok(m === "GET" ? [] : [{}], m === "GET" ? 200 : 201);
    }
    if (u.includes("/auth/v1/user")) return ok({ id: userId, email: role + "@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" });
    if (u.includes("/auth/v1/token")) return ok({ access_token: "tok", user: { id: userId, email: "owner@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" } });
    if (u.includes("/rest/v1/profiles")) return ok([{ role }]);
    if (u.includes("/rest/v1/audit_log") && m === "POST") { audit.push(JSON.parse(opts.body || "{}")); return ok(undefined, 201); }
    if (u.includes("api.anthropic.com")) return ok({ content: [{ type: "text", text: JSON.stringify(ANALYSIS) }] });
    if (u.includes("api.resend.com")) return ok({ id: "em" });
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
    return ok(m === "GET" ? [] : [{}], m === "GET" ? 200 : 201);
  };
  return { calls, audit };
}
async function call(mod, body, token, method = "POST") {
  delete require.cache[require.resolve(mod)];
  const res = mkRes();
  await require(mod)({ method, body, headers: token ? { authorization: "Bearer " + token } : {} }, res);
  return res;
}
const patches = (calls) => calls.filter((c) => c.m === "PATCH" && c.u.includes("/inspection_reports"));

// ── Spend cap exceeded ──
test("AI spend cap exceeded: analyze is refused with 429 AI_SPEND_CAP and stores nothing", async () => {
  const prev = { ai: process.env.AI_ANALYSIS_ENABLED, cap: process.env.AI_DAILY_SPEND_CAP_USD, be: process.env.RATE_LIMIT_BACKEND };
  process.env.AI_ANALYSIS_ENABLED = "true"; process.env.AI_DAILY_SPEND_CAP_USD = "0.05"; process.env.RATE_LIMIT_BACKEND = "memory";
  rl.resetMemory();
  try {
    const { calls } = install({ role: "realtor", userId: "u-owner" });
    const res = await call("../api/analyze.js", { mode: "analyze", reportText: "Roof is aged and needs replacement soon.", inspectorName: "X" }, "t");
    assert.strictEqual(res.code, 429, JSON.stringify(res.body));
    assert.strictEqual(res.body.error, "AI_SPEND_CAP");
    assert.ok(!calls.some((c) => c.u.includes("api.anthropic.com")), "no model call after the cap");
    assert.ok(!calls.some((c) => c.m === "POST" && c.u.includes("/inspection_reports")), "nothing stored after the cap");
    // sanity: with headroom the cap does not block
    process.env.AI_DAILY_SPEND_CAP_USD = "1000"; rl.resetMemory();
    const ok = await rl.addAiSpend({ SB: "http://sb.local", SK: "svc", usd: 0.08 });
    assert.strictEqual(ok.ok, true);
    await rl.addAiSpend({ SB: "http://sb.local", SK: "svc", usd: 999.9 });
    const over = await rl.addAiSpend({ SB: "http://sb.local", SK: "svc", usd: 0.08 });
    assert.strictEqual(over.ok, false);
  } finally {
    if (prev.ai === undefined) delete process.env.AI_ANALYSIS_ENABLED; else process.env.AI_ANALYSIS_ENABLED = prev.ai;
    process.env.AI_DAILY_SPEND_CAP_USD = prev.cap; if (prev.be === undefined) delete process.env.RATE_LIMIT_BACKEND; else process.env.RATE_LIMIT_BACKEND = prev.be;
    rl.resetMemory();
  }
});

// ── Rate limiter fails closed ──
test("rate limiter fails closed when api_rate_limits is missing or Supabase errors", async () => {
  const prev = process.env.RATE_LIMIT_BACKEND;
  delete process.env.RATE_LIMIT_BACKEND;
  try {
    for (const status of [404, 400, 401, 500]) {
      install({ rateLimitStatus: status });
      const r = await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "auth", key: "k", limit: 10, windowMs: 60000 });
      assert.strictEqual(r.ok, false, "status " + status + " must not allow the request");
    }
    install({ rateLimitStatus: 200 });
    const good = await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "auth", key: "k", limit: 10, windowMs: 60000 });
    assert.strictEqual(good.ok, true);
    const savedFetch = global.fetch;
    global.fetch = async () => { throw new Error("network down"); };
    const thrown = await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "auth", key: "k", limit: 10, windowMs: 60000 });
    assert.strictEqual(thrown.ok, false, "network failure must not allow the request");
    global.fetch = savedFetch;
    const missingCfg = await rl.rateLimit({ SB: "", SK: "", bucket: "auth", key: "k", limit: 10, windowMs: 60000 });
    assert.strictEqual(missingCfg.ok, false);
    // endpoint level: signin is refused (429) when the limiter backend is unavailable
    install({ rateLimitStatus: 404 });
    const res = await call("../api/auth.js", { action: "signin", email: "owner@example.test", password: "pw" });
    assert.strictEqual(res.code, 429, JSON.stringify(res.body));
  } finally { if (prev === undefined) delete process.env.RATE_LIMIT_BACKEND; else process.env.RATE_LIMIT_BACKEND = prev; }
});

// ── Decrypt failure never falls back to plaintext ──
test("atRest decrypt failure does not fall back to plaintext analysis or recipient email", () => {
  const id = "r-dec";
  const good = atRest.writeAnalysisData(id, { summary: "encrypted copy" });
  const wrongAad = atRest.writeAnalysisData("other-id", { summary: "encrypted copy" });
  const tampered = { ...good.analysis_data_enc, ct: Buffer.from("tampered").toString("base64") };
  for (const enc of [wrongAad.analysis_data_enc, tampered, { v: 1, ct: "QQ==" }]) {
    const row = { id, analysis_data_enc: enc, analysis_data: { summary: "PLAINTEXT FALLBACK CANARY" } };
    assert.strictEqual(atRest.readAnalysisData(row), null, "unreadable ciphertext => null, not plaintext");
    const h = atRest.hydrateReportSecrets(row);
    assert.strictEqual(h.analysis_data, null);
    assert.ok(!JSON.stringify(h).includes("PLAINTEXT FALLBACK CANARY"));
  }
  // readable ciphertext wins over plaintext
  assert.deepStrictEqual(atRest.readAnalysisData({ id, ...good, analysis_data: { summary: "plain" } }), { summary: "encrypted copy" });
  // no ciphertext: legacy plaintext is used
  assert.deepStrictEqual(atRest.readAnalysisData({ id, analysis_data_enc: null, analysis_data: { summary: "plain" } }), { summary: "plain" });
  const sid = "share-dec";
  const w = atRest.writeRecipientEmail(sid, "invited@example.test", "share");
  const bad = { ...w.recipient_email_enc, ct: Buffer.from("x").toString("base64") };
  assert.strictEqual(atRest.readRecipientEmail({ id: sid, recipient_email_enc: bad, recipient_email: "fallback@example.test" }, "share"), "");
  assert.strictEqual(atRest.readRecipientEmail({ id: "different", recipient_email_enc: w.recipient_email_enc, recipient_email: "fallback@example.test" }, "share"), "");
  assert.strictEqual(atRest.readRecipientEmail({ id: sid, ...w }, "share"), "invited@example.test");
  const ex = atRest.writeExcerpt("r-ex", "excerpt text");
  assert.strictEqual(atRest.readExcerpt({ id: "r-ex", report_text_excerpt_enc: { ...ex.report_text_excerpt_enc, ct: "AAAA" }, report_text_excerpt: "plain excerpt" }), null);
});

// ── Enc columns stripped from views ──
test("analysis_data_enc and report_text_excerpt_enc never appear in legacy, owner, invited or staff views", () => {
  const row = mkRow({ review_status: "approved", reviewed_at: "2026-12-02T00:00:00Z", analysis_data: ANALYSIS,
    analysis_data_enc: { v: 1, ct: "ENCCOPY" }, report_text_excerpt_enc: { v: 1, ct: "ENCEXC" } });
  const outs = [
    allowlist.toLegacyReportView(row, { staff: true }), allowlist.toLegacyReportView(row, {}),
    views.toReportView(row, { staff: true }), views.toReportView(row, { isOwner: true }), views.toReportView(row, { invited: true }),
    atRest.hydrateReportSecrets(row),
  ];
  for (const o of outs) {
    const keys = JSON.stringify(o);
    assert.ok(!keys.includes("analysis_data_enc") && !keys.includes("report_text_excerpt_enc") && !keys.includes("ENCCOPY") && !keys.includes("ENCEXC"), keys);
  }
  for (const k of ["analysis_data_enc", "report_text_excerpt_enc"]) {
    assert.ok(allowlist.LEGACY_REPORT_FORBIDDEN_KEYS.includes(k), k + " on legacy forbidden list");
    assert.ok(require("../server/authz").FORBIDDEN_USER_REPORT_KEYS.includes(k), k + " on user forbidden list");
  }
});

// ── Archive guard (behavioral) ──
test("sbPatch refuses any body carrying archive columns, before any network write", async () => {
  const src = fs.readFileSync(require.resolve("../api/analyze.js"), "utf8");
  const start = src.indexOf("async function sbPatch");
  const end = src.indexOf("\n  }", start) + 4;
  assert.ok(start > 0 && end > start);
  const fnSrc = src.slice(start, end);
  let fetches = 0;
  const fakeFetch = async () => { fetches++; return { ok: true, text: async () => "[{}]" }; };
  const log = () => {};
  const sbPatch = new Function("SB", "SK", "fetch", "log", "sbHeaders", fnSrc + "; return sbPatch;")("http://sb.local", "svc", fakeFetch, log, {});
  for (const k of ["analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at"]) {
    for (const v of [null, "x", ARCHIVE]) {
      const ok = await sbPatch("inspection_reports?id=eq.x", { review_status: "approved", [k]: v });
      assert.strictEqual(ok, false, "sbPatch must refuse " + k);
    }
  }
  assert.strictEqual(fetches, 0, "refused patches never reach the database");
  assert.strictEqual(await sbPatch("inspection_reports?id=eq.x", { review_status: "approved" }), true);
  assert.strictEqual(fetches, 1);
});

test("review_approve on a legacy row leaves analysis_archive_enc and its timestamps unchanged", async () => {
  const row = mkRow();
  const { calls } = install({ reports: [row] });
  const res = await call("../api/analyze.js", { mode: "review_approve", reportId: PUBLIC }, "t");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.deepStrictEqual(row.analysis_archive_enc, ARCHIVE);
  assert.strictEqual(row.analysis_archived_at, "2026-12-01T00:00:00Z");
  for (const p of patches(calls)) for (const k of ["analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at"]) assert.ok(!(k in JSON.parse(p.body)), k);
});

// ── review_approve pending guard ──
test("review_approve returns 409 NOT_PENDING for rows that are not pending, and writes nothing", async () => {
  for (const status of ["approved", "rejected"]) {
    const row = mkRow({ review_status: status, reviewed_at: "2026-12-02T00:00:00Z" });
    const before = JSON.stringify(row);
    const { calls, audit } = install({ reports: [row] });
    const res = await call("../api/analyze.js", { mode: "review_approve", reportId: PUBLIC }, "t");
    assert.strictEqual(res.code, 409, status + ": " + JSON.stringify(res.body));
    assert.strictEqual(res.body.error, "NOT_PENDING");
    assert.strictEqual(patches(calls).length, 0, "no write");
    assert.strictEqual(audit.filter((a) => a.action === "review_approve").length, 0, "no approve audit");
    assert.strictEqual(JSON.stringify(row), before);
  }
});
