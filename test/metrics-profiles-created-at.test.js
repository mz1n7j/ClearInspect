// Insights users list: profiles has no created_at in prod, so the kpis query must not select it and must take
// created_at from auth.users (service role). Synthetic data only.
const test = require("node:test");
const assert = require("node:assert");

process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";

function mkRes() {
  const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, send(b) { r.body = b; return r; }, end() { return r; } };
  return r;
}
const ok = (b, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => b, text: async () => JSON.stringify(b) });

async function run({ profilesFail = false, authFail = false } = {}) {
  const calls = [];
  global.fetch = async (url) => {
    const u = String(url); calls.push(u);
    if (u.includes("/auth/v1/user")) return ok({ id: "u-admin", email: "admin@example.test" });
    if (u.includes("/auth/v1/admin/users")) {
      if (authFail) return ok({}, 500);
      return ok({ users: [{ id: "u-admin", created_at: "2026-10-01T00:00:00Z" }, { id: "u-buyer", created_at: "2026-11-05T00:00:00Z" }] });
    }
    if (u.includes("/rest/v1/profiles") && u.includes("select=role")) return ok([{ role: "admin" }]);
    if (u.includes("/rest/v1/profiles?select=id,")) {
      // Emulate prod: selecting the non-existent profiles.created_at is a PostgREST 400.
      if (/select=[^&]*created_at/.test(u)) return ok({ code: "42703", message: "column profiles.created_at does not exist" }, 400);
      return ok([
        { id: "u-admin", email: "admin@example.test", name: "A", role: "admin", login_count: 2 },
        { id: "u-buyer", email: "buyer@example.test", name: "B", role: "buyer", login_count: 1 },
      ]);
    }
    return ok([]);
  };
  delete require.cache[require.resolve("../api/metrics")];
  const res = mkRes();
  await require("../api/metrics")({ method: "POST", headers: { authorization: "Bearer admin" }, body: { action: "kpis" } }, res);
  return { res, calls };
}

test("kpis users list does not select profiles.created_at and fills created_at from auth.users", async () => {
  const { res, calls } = await run();
  assert.strictEqual(res.code, 200);
  assert.ok(Array.isArray(res.body.users));
  assert.strictEqual(res.body.users.length, 2);
  const sel = calls.find((c) => c.includes("/rest/v1/profiles?select=id,"));
  assert.ok(sel && !/created_at/.test(sel), sel);
  assert.deepStrictEqual(res.body.users.map((u) => u.created_at), ["2026-10-01T00:00:00Z", "2026-11-05T00:00:00Z"]);
});

test("kpis users list still loads (created_at null) if the auth users lookup fails", async () => {
  const { res } = await run({ authFail: true });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.users.length, 2);
  assert.ok(res.body.users.every((u) => u.created_at === null));
});
