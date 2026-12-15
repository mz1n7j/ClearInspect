// With BILLING_ENABLED unset/false, no Stripe/Supabase call may happen and checkout returns "free beta".
const test = require("node:test");
const assert = require("node:assert");

const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; } }; return r; };
async function call(mod, body, method = "POST", headers = {}) {
  let fetched = 0; const orig = global.fetch; global.fetch = async () => { fetched++; throw new Error("network call while billing off"); };
  try { const res = mkRes(); await require(mod)({ method, body, headers }, res); return { res, fetched }; } finally { global.fetch = orig; }
}

test("billing endpoints are free-beta and make no network calls when flag is off", async () => {
  delete process.env.BILLING_ENABLED; process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  for (const [mod, action] of [["../api/billing", "signup_checkout"], ["../api/billing", "checkout"], ["../api/billing", "confirm_signup"], ["../api/billing", "cancel"],
    ["../api/correction", "checkout"], ["../api/correction", "webhook"]]) {
    process.env.SUPABASE_URL = "https://x.invalid"; process.env.SUPABASE_SERVICE_KEY = "k";
    const { res, fetched } = await call(mod, { action, role: "realtor", email: "t@example.test" });
    assert.strictEqual(res.code, 200, `${mod} ${action}`); assert.strictEqual(res.body.freeBeta, true); assert.strictEqual(fetched, 0);
  }
});

test("stripe webhook is inert when flag is off", async () => {
  delete process.env.BILLING_ENABLED;
  const { res, fetched } = await call("../api/stripe-webhook", { id: "evt_test" });
  assert.strictEqual(res.code, 200); assert.strictEqual(res.body.ignored, "billing disabled"); assert.strictEqual(fetched, 0);
});

test("flag must be exactly 'true'; hasAccess requires an authenticated user", () => {
  const b = require("../server/billing");
  for (const v of ["1", "TRUE", "yes", "", undefined]) { if (v === undefined) delete process.env.BILLING_ENABLED; else process.env.BILLING_ENABLED = v; assert.strictEqual(b.billingEnabled(), false); }
  delete process.env.BILLING_ENABLED;
  assert.strictEqual(b.hasAccess({ user: null, paidOk: true }), false);
  assert.strictEqual(b.hasAccess({ user: { id: "u" }, paidOk: false }), true);
  process.env.BILLING_ENABLED = "true";
  assert.strictEqual(b.hasAccess({ user: { id: "u" }, paidOk: false }), false);
  delete process.env.BILLING_ENABLED;
});

test("inspector register_checkout requires auth before the free-beta answer", async () => {
  delete process.env.BILLING_ENABLED; process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  process.env.SUPABASE_URL = "https://x.invalid"; process.env.SUPABASE_SERVICE_KEY = "k";
  const { res, fetched } = await call("../api/inspector", { action: "register_checkout", name: "n", licenseNo: "TEST-1" });
  assert.strictEqual(res.code, 401); assert.ok(!res.body.freeBeta); assert.strictEqual(fetched, 0);
});
