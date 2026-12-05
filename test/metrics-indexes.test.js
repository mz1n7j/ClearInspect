// LOW follow-ups: metrics reads inspection_reports (not a missing /reports table);
// disputes list hydrates filed_by_email from pii_enc and never returns the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const crypto = require("crypto");

test("metrics.js queries inspection_reports, not /rest/v1/reports", () => {
  const src = fs.readFileSync(require("path").join(__dirname, "../api/metrics.js"), "utf8");
  assert.ok(!/\/rest\/v1\/reports[?'"]/.test(src));
  assert.ok(/\/rest\/v1\/inspection_reports\?select=submitted_by/.test(src));
});

test("0004 drops the duplicate submitted_by index and adds email_sends.report_id", () => {
  const sql = fs.readFileSync(require("path").join(__dirname, "../db/migrations/0004_index_cleanup.sql"), "utf8");
  assert.ok(/drop index if exists public\.idx_reports_submitted/.test(sql));
  assert.ok(/email_sends_report_id_idx/.test(sql));
  assert.ok(/email_sends \(report_id\)/.test(sql));
});

test("disputes list hydrates filed_by_email from pii_enc and strips pii_enc", async () => {
  for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) {
    process.env[k] = crypto.randomBytes(32).toString("base64");
  }
  process.env.SUPABASE_URL = "http://sb.local";
  process.env.SUPABASE_SERVICE_KEY = "svc";
  const { encryptField } = require("../server/privacy/crypto");
  const id = "11111111-1111-4111-8111-111111111111";
  const enc = encryptField(JSON.stringify({ filedByEmail: "analyst.case@example.test" }), `disputes:${id}:pii`);
  const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
  global.fetch = async (url, opts = {}) => {
    const u = String(url); const h = opts.headers || {};
    if (u.includes("/auth/v1/user")) return ok({ id: "u-admin", email: "admin@example.test" });
    if (u.includes("/rest/v1/profiles?")) return ok([{ id: "u-admin", role: "admin", email: "admin@example.test", name: "n" }]);
    if (u.includes("/rest/v1/disputes?select=*")) return ok([{ id, status: "pending", filed_by_email: null, pii_enc: enc }]);
    return ok([]);
  };
  const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; } }; return r; };
  delete require.cache[require.resolve("../api/disputes")];
  const res = mkRes();
  await require("../api/disputes")({ method: "POST", body: { action: "list" }, headers: { authorization: "Bearer t" } }, res);
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.disputes.length, 1);
  assert.strictEqual(res.body.disputes[0].filed_by_email, "analyst.case@example.test");
  assert.ok(!("pii_enc" in res.body.disputes[0]));
});
