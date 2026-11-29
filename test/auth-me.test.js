// /api/auth action "me" (hotfix/auth-me). Network stubbed; synthetic users only.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
const USERS = { "t-buyer": { id: "u-buyer", email: "buyer@example.test", role: "buyer" }, "t-admin": { id: "u-admin", email: "admin@example.test", role: "admin" },
  "t-noprof": { id: "u-noprof", email: "noprof@example.test", role: null } };
const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j });
global.fetch = async (url, opts = {}) => {
  const u = decodeURIComponent(String(url)); const h = opts.headers || {};
  if (u.includes("/auth/v1/user")) { const x = USERS[String(h.Authorization || "").replace("Bearer ", "")]; return x ? ok({ id: x.id, email: x.email }) : ok({}, 401); }
  if (u.includes("/rest/v1/profiles?id=eq.")) { const id = u.match(/id=eq\.([^&]+)/)[1]; const x = Object.values(USERS).find((v) => v.id === id); return ok(x && x.role ? [{ role: x.role }] : []); }
  return ok([]);
};
const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; } }; return r; };
const handler = require("../api/auth");
const call = async (body, token) => { const res = mkRes(); await handler({ method: "POST", body, headers: token ? { authorization: `Bearer ${token}` } : {} }, res); return res; };

test("auth me: 401 without a valid session", async () => {
  assert.strictEqual((await call({ action: "me" })).code, 401);
  assert.strictEqual((await call({ action: "me" }, "bogus")).code, 401);
});
test("auth me: role from profiles.role (request role ignored), pseudonymous id, email from token, no-store", async () => {
  const key = crypto.randomBytes(32); process.env.PUBLIC_ID_HMAC_KEY_B64 = key.toString("base64");
  const r = await call({ action: "me", role: "admin" }, "t-buyer");
  assert.strictEqual(r.code, 200);
  assert.deepStrictEqual(Object.keys(r.body).sort(), ["email", "public_user_id", "role"]);
  assert.strictEqual(r.body.role, "buyer");
  assert.strictEqual(r.body.email, "buyer@example.test");
  assert.strictEqual(r.body.public_user_id, `usr_${crypto.createHmac("sha256", key).update("u-buyer").digest("base64url").slice(0, 22)}`);
  assert.ok(!JSON.stringify(r.body).includes("u-buyer"));
  assert.strictEqual(r.headers["Cache-Control"], "no-store");
  assert.strictEqual((await call({ action: "me" }, "t-admin")).body.role, "admin");
  assert.strictEqual((await call({ action: "me" }, "t-noprof")).body.role, null);
  delete process.env.PUBLIC_ID_HMAC_KEY_B64;
  assert.strictEqual((await call({ action: "me" }, "t-buyer")).body.public_user_id, null);
});
