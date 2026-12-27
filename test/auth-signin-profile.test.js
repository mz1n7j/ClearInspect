// Sign-in profile is an allowlist of what App.jsx actually reads. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert");

const { PUBLIC_PROFILE_FIELDS, toPublicProfile } = require("../server/authz");

const APP_JSX_PROFILE_KEYS = [
  "id", "email", "name", "license_number",
  "subscription_status", "trial_started_at", "inspection_count",
  "terms_accepted_at", "terms_version",
];

test("PUBLIC_PROFILE_FIELDS is exactly the profile keys App.jsx and DisputeComponents read from the session", () => {
  assert.deepStrictEqual([...PUBLIC_PROFILE_FIELDS].sort(), [...APP_JSX_PROFILE_KEYS].sort());
  const fs = require("fs");
  const path = require("path");
  const front = ["src/App.jsx", "src/DisputeComponents.jsx"]
    .map((f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8")).join("\n");
  for (const k of PUBLIC_PROFILE_FIELDS) {
    assert.ok(front.includes("." + k) || front.includes("?." + k), `frontend no longer reads ${k}; trim the allowlist`);
  }
  // Sensitive columns InspectQA saw on the live sign-in payload must not be allowlisted.
  for (const k of ["stripe_customer_id", "login_count", "session_count", "last_login_at", "last_seen_at"]) {
    assert.ok(!PUBLIC_PROFILE_FIELDS.includes(k), k);
  }
});

test("toPublicProfile drops stripe_customer_id, login counters, and any unknown column", () => {
  const out = toPublicProfile({
    id: "u-buyer",
    email: "buyer@example.test",
    name: "Pat Buyer",
    license_number: "TX-0001",
    subscription_status: "free_beta",
    trial_started_at: null,
    inspection_count: 2,
    terms_accepted_at: "2026-01-01T00:00:00Z",
    terms_version: "1.1",
    stripe_customer_id: "cus_LIVE_should_not_leak",
    login_count: 99,
    session_count: 99,
    last_login_at: "2026-01-02T00:00:00Z",
    last_seen_at: "2026-01-02T00:00:00Z",
    role: "buyer",
    secret_column: "nope",
  });
  assert.deepStrictEqual(Object.keys(out).sort(), [...PUBLIC_PROFILE_FIELDS].sort());
  assert.strictEqual(out.id, "u-buyer");
  assert.strictEqual(out.license_number, "TX-0001");
  assert.strictEqual(out.inspection_count, 2);
  const blob = JSON.stringify(out);
  assert.ok(!/cus_LIVE|secret_column|"role":"buyer"|login_count|session_count/.test(blob), blob);
  assert.strictEqual(toPublicProfile(null), null);
});

test("signin selects only the allowlist, never select=*, and returns the trimmed profile", async () => {
  const calls = [];
  const prev = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url));
    calls.push({ u, m: opts.method || "GET", body: opts.body ? String(opts.body) : "" });
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/token")) {
      return ok({ access_token: "tok-buyer", user: { id: "u-buyer", email: "buyer@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" } });
    }
    if (u.includes("/rest/v1/profiles?id=eq.u-buyer") && (opts.method || "GET") === "GET") {
      if (u.includes("select=login_count,session_count")) return ok([{ login_count: 4, session_count: 4 }]);
      return ok([{
        id: "u-buyer", email: "buyer@example.test", name: "Pat Buyer", license_number: "TX-0001",
        subscription_status: "free_beta", trial_started_at: null, inspection_count: 2,
        terms_accepted_at: "2026-01-01T00:00:00Z", terms_version: "1.1",
      }]);
    }
    if (u.includes("/rest/v1/profiles?id=eq.u-buyer") && opts.method === "PATCH") return ok([], 204);
    return ok([]);
  };
  process.env.SUPABASE_URL = "http://sb.local";
  process.env.SUPABASE_SERVICE_KEY = "svc-test";
  delete require.cache[require.resolve("../api/auth.js")];
  const handler = require("../api/auth.js");
  const res = { headers: {}, setHeader(k, v) { res.headers[k] = v; }, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; }, end() { return res; } };
  await handler({ method: "POST", body: { action: "signin", email: "buyer@example.test", password: "x" }, headers: {} }, res);
  global.fetch = prev;
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.headers["Cache-Control"], "no-store");
  assert.ok(res.body.session && res.body.session.access_token === "tok-buyer");
  assert.deepStrictEqual(Object.keys(res.body.profile).sort(), [...PUBLIC_PROFILE_FIELDS].sort());
  assert.strictEqual(res.body.profile.license_number, "TX-0001");
  const profileGets = calls.filter((c) => c.u.includes("/rest/v1/profiles") && c.m === "GET");
  assert.ok(profileGets.some((c) => c.u.includes("select=" + PUBLIC_PROFILE_FIELDS.join(",")) || PUBLIC_PROFILE_FIELDS.every((k) => c.u.includes(k))));
  assert.ok(!profileGets.some((c) => c.u.includes("select=*") || c.u.includes("stripe_customer_id")));
  assert.ok(!JSON.stringify(res.body).includes("stripe_customer") && !JSON.stringify(res.body).includes("login_count"));
});
