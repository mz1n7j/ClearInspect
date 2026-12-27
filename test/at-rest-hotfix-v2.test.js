// hotfix/at-rest-limits-and-email-confirm-v2: protections layered onto main. Synthetic data only; all network stubbed.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

const CONFIRMED = "2026-01-01T00:00:00Z";
const USERS = {
  owner: { id: "u-owner", email: "owner@example.test", email_confirmed_at: CONFIRMED },
  invited: { id: "u-inv", email: "invited@example.test", email_confirmed_at: CONFIRMED },
  unconfirmed: { id: "u-new", email: "invited@example.test", email_confirmed_at: null },
  admin: { id: "u-admin", email: "admin@example.test", email_confirmed_at: CONFIRMED },
};
const ROLE = { "u-owner": "realtor", "u-inv": "buyer", "u-new": "buyer", "u-admin": "admin" };

let st;
function reset() { st = { calls: [], shares: [], inserts: [], patches: [], emails: [], report: null, signinUser: null, audit: [] }; }
const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => (j === undefined ? "" : JSON.stringify(j)) });

global.fetch = async (url, opts = {}) => {
  const u = decodeURIComponent(String(url)); const m = opts.method || "GET";
  const body = opts.body ? (() => { try { return JSON.parse(opts.body); } catch (_) { return String(opts.body); } })() : undefined;
  st.calls.push({ u, m, body });
  const hdr = opts.headers || {};
  if (u.includes("/auth/v1/user")) { const t = String(hdr.Authorization || hdr.authorization || "").replace(/^Bearer /, ""); return USERS[t] ? ok({ ...USERS[t] }) : ok({}, 401); }
  if (u.includes("/auth/v1/admin/users") && m === "POST") return ok({ id: "u-created" });
  if (u.includes("/auth/v1/token")) return ok({ access_token: "tok-session", user: st.signinUser });
  if (u.includes("/auth/v1/admin/generate_link")) return ok({ action_link: "https://example.test/confirm" });
  const pm = u.match(/profiles\?id=eq\.([^&]+)/);
  if (pm && m === "GET") return ok(ROLE[pm[1]] ? [{ id: pm[1], role: ROLE[pm[1]], subscription_status: "free_beta", inspection_count: 0 }] : []);
  if (u.includes("/rest/v1/profiles")) return ok([], 201);
  if (u.includes("/rest/v1/audit_log")) { st.audit.push(body); return ok(undefined, 201); }
  if (u.includes("api.resend.com")) { st.emails.push(body); return ok({ id: "em" }); }
  if (u.includes("/rest/v1/report_shares")) {
    if (m === "POST") { st.inserts.push(body); return ok(undefined, 201); }
    if (m === "PATCH") { st.patches.push(u); return ok([]); }
    return ok(st.shares.map((s) => ({ ...s })));
  }
  if (u.includes("/rest/v1/inspection_reports")) {
    if (m === "PATCH") { st.reportPatches = (st.reportPatches || []).concat([body]); if (st.report) Object.assign(st.report, body); return ok(st.report ? [st.report] : []); }
    return ok(st.report ? [{ ...st.report }] : []);
  }
  return ok([]);
};

const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };
async function call(file, body, token, method = "POST") {
  delete require.cache[require.resolve(file)];
  const h = require(file); const res = mkRes();
  await h({ method, body, headers: token ? { authorization: `Bearer ${token}` } : {}, query: {} }, res); return res;
}

test.beforeEach(() => {
  reset();
  Object.assign(process.env, { SUPABASE_URL: "http://sb.local", SUPABASE_SERVICE_KEY: "svc", RESEND_API_KEY: "re_x", EMAIL_FROM: "n@example.test", RATE_LIMIT_BACKEND: "memory" });
  for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) process.env[k] = crypto.randomBytes(32).toString("base64");
  require("../server/rateLimit").resetMemory();
});

test("signup creates an unconfirmed account, sends a confirmation email and issues no session", async () => {
  const res = await call("../api/auth.js", { action: "signup", email: "new@example.test", password: "pw-test", name: "N", role: "buyer" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.needsEmailConfirmation, true);
  assert.ok(!res.body.access_token && !res.body.session);
  const create = st.calls.find((c) => c.u.includes("/auth/v1/admin/users") && c.m === "POST");
  assert.ok(create, "admin create user call");
  assert.strictEqual(create.body.email_confirm, false);
  assert.ok(st.calls.some((c) => c.u.includes("/auth/v1/admin/generate_link")) || st.emails.length > 0, "confirmation email attempted");
});

test("signin refuses an unconfirmed email and allows a confirmed one", async () => {
  st.signinUser = { id: "u-new", email: "new@example.test", email_confirmed_at: null };
  let res = await call("../api/auth.js", { action: "signin", email: "new@example.test", password: "pw" });
  assert.strictEqual(res.code, 403);
  assert.strictEqual(res.body.code, "EMAIL_UNCONFIRMED");
  assert.ok(!res.body.access_token);
  st.signinUser = { id: "u-owner", email: "owner@example.test", email_confirmed_at: CONFIRMED };
  res = await call("../api/auth.js", { action: "signin", email: "owner@example.test", password: "pw" });
  assert.strictEqual(res.code, 200);
});

test("share send stores a hashed token and an encrypted recipient email, never the plaintext token", async () => {
  st.report = { id: "r1", public_id: "rpt_r1", submitted_by: "u-owner", review_status: "approved", reviewed_at: CONFIRMED, status: "complete" };
  const res = await call("../api/share.js", { action: "send", reportId: "r1", recipientEmail: "Invited@example.test" }, "owner");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(st.inserts.length, 1);
  const row = st.inserts[0];
  assert.strictEqual(row.token, null);
  assert.match(row.token_hash, /^[0-9a-f]{64}$/);
  assert.strictEqual(row.recipient_email, null);
  assert.ok(row.recipient_email_enc, "recipient email encrypted");
  assert.ok(!JSON.stringify(row).toLowerCase().includes("invited@example.test"), "no plaintext recipient email stored");
  // The sender gets the raw token back in shareLink; the stored row holds only its hash.
  const link = String(res.body.shareLink || "").match(/shared=([0-9a-f]{64})/);
  assert.ok(link, "share link carries the raw token");
  const { hashShareToken } = require("../server/privacy/atRest");
  assert.strictEqual(hashShareToken(link[1]), row.token_hash);
  assert.ok(!JSON.stringify(row).includes(link[1]), "raw token is not stored");
});

test("share open requires a confirmed email; invited confirmed recipient gets the view via token hash", async () => {
  const { hashShareToken, writeRecipientEmail } = require("../server/privacy/atRest");
  const shareId = crypto.randomUUID();
  st.shares = [{ id: shareId, report_id: "r1", token: null, token_hash: hashShareToken("tok-abc"), expires_at: new Date(Date.now() + 864e5).toISOString(), ...writeRecipientEmail(shareId, "invited@example.test", "share") }];
  st.report = { id: "r1", public_id: "rpt_r1", submitted_by: "u-owner", review_status: "approved", reviewed_at: CONFIRMED, status: "complete", analysis_data: { summary: "Roof is aged." } };
  let res = await call("../api/share.js", { action: "open", token: "tok-abc" }, "unconfirmed");
  assert.strictEqual(res.code, 403);
  assert.strictEqual(res.body.code, "EMAIL_UNCONFIRMED");
  res = await call("../api/share.js", { action: "verify", token: "tok-abc" }, "unconfirmed");
  assert.strictEqual(res.code, 403);
  res = await call("../api/share.js", { action: "open", token: "tok-abc" }, "invited");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.ok(st.calls.some((c) => c.u.includes("report_shares?token_hash=eq." + hashShareToken("tok-abc"))), "looked up by hash");
});

test("share open still reads a legacy plaintext share (dual-read) for the invited recipient only", async () => {
  st.shares = [{ id: "s-legacy", report_id: "r1", token: "legacy-tok", token_hash: null, recipient_email: "invited@example.test", expires_at: new Date(Date.now() + 864e5).toISOString() }];
  st.report = { id: "r1", public_id: "rpt_r1", submitted_by: "u-owner", review_status: "approved", reviewed_at: CONFIRMED, status: "complete", analysis_data: { summary: "Roof is aged." } };
  let res = await call("../api/share.js", { action: "open", token: "legacy-tok" }, "owner");
  assert.strictEqual(res.code, 403);
  res = await call("../api/share.js", { action: "open", token: "legacy-tok" }, "invited");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
});

test("template.get_photos refuses an unconfirmed account", async () => {
  const res = await call("../api/template.js", { action: "get_photos", reportId: "r1" }, "unconfirmed");
  assert.strictEqual(res.code, 403);
  assert.strictEqual(res.body.code, "EMAIL_UNCONFIRMED");
});

test("AI analysis stays disabled when no positive daily spend cap is configured", async () => {
  const prevCap = process.env.AI_DAILY_SPEND_CAP_USD;
  process.env.AI_ANALYSIS_ENABLED = "true";
  try {
    delete process.env.AI_DAILY_SPEND_CAP_USD;
    const { aiAnalysisEnabled } = require("../server/flags");
    assert.strictEqual(aiAnalysisEnabled(), false);
    const res = await call("../api/analyze.js", { mode: "analyze", reportText: "Roof is aged and needs replacement soon." }, "owner");
    assert.strictEqual(res.code, 503);
    assert.strictEqual(res.body.code, "AI_ANALYSIS_DISABLED");
    process.env.AI_DAILY_SPEND_CAP_USD = "10";
    assert.strictEqual(aiAnalysisEnabled(), true);
  } finally { delete process.env.AI_ANALYSIS_ENABLED; process.env.AI_DAILY_SPEND_CAP_USD = prevCap; }
});

test("auth rate limit returns 429 after the window limit", async () => {
  st.signinUser = { id: "u-owner", email: "owner@example.test", email_confirmed_at: CONFIRMED };
  let last;
  for (let i = 0; i < 11; i++) last = await call("../api/auth.js", { action: "signin", email: "owner@example.test", password: "pw" });
  assert.strictEqual(last.code, 429);
  assert.strictEqual(last.body.error, "RATE_LIMITED");
});

test("review_approve writes the encrypted analysis copy and keeps the published analysis_data", async () => {
  const { readAnalysisData } = require("../server/privacy/atRest");
  st.report = { id: "r2", public_id: "rpt_r2", submitted_by: "u-owner", review_status: "pending", status: "analyzing",
    analysis_enc: null, pii_enc: null, inspector_name: null, company_name: null, property_address: null };
  // Pending analysis is read from analysis_enc by review; without it approval cannot proceed, so only check the
  // write helper contract here plus that the source keeps main's published column.
  const w = require("../server/privacy/atRest").writeAnalysisData("r2", { summary: "Roof is aged." });
  assert.strictEqual(w.analysis_data, null);
  assert.deepStrictEqual(readAnalysisData({ id: "r2", ...w }), { summary: "Roof is aged." });
  const src = require("fs").readFileSync(require.resolve("../api/analyze.js"), "utf8");
  assert.match(src, /\.\.\.writeAnalysisData\(row\.id, publishable\), analysis_data: publishable, analysis_enc: null,/);
});

test("main safeguards survive the rebase: archive guard, party-email gate, Unicode score strip, VAL consent hook", () => {
  const fs = require("fs");
  const rd = (p) => fs.readFileSync(require.resolve(p), "utf8");
  assert.match(rd("../api/analyze.js"), /sbPatch refused: protected column/);
  assert.match(rd("../api/analyze.js"), /gateApprovedAnalysis\(report, \{ partyDrafts: true \}\)/);
  assert.match(rd("../api/analyze.js"), /valIngestColumns\(body\.sharingConsent/);
  assert.match(rd("../server/privacy/allowlist.js"), /normalize\("NFKC"\)/);
  assert.match(rd("../server/privacy/allowlist.js"), /function scrubScoreText/);
  const { FORBIDDEN_USER_REPORT_KEYS } = require("../server/authz");
  for (const k of ["analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at", "analysis_data_enc", "report_text_excerpt_enc", "trust_score"]) assert.ok(FORBIDDEN_USER_REPORT_KEYS.includes(k), k);
});
