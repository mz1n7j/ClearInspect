// Privacy-safe signup KPI tracking: no PII stored or returned; track failures never break signup.
const test = require("node:test");
const assert = require("node:assert");
const {
  track, flushEvents, sanitizeProps, sanitizeUserId, PROP_ALLOWLIST, FORBIDDEN_PROP_KEYS,
} = require("../server/events");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "svc";
delete process.env.BILLING_ENABLED;

const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BUYER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NEW_USER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const PII_KEYS = ["email", "name", "ip", "address", "phone", "property_address", "buyer_email"];

const mkRes = () => {
  const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} };
  return r;
};

test("sanitizeProps drops PII keys and keeps only the allowlist", () => {
  const out = sanitizeProps({
    terms_version: "1.0",
    source: "signup",
    email: "person@example.test",
    name: "Jane Q Example",
    ip: "203.0.113.10",
    address: "100 Example St",
    phone: "555-0100",
    property_address: "100 Example St",
    buyer_email: "b@example.test",
    plan: "free_beta",
    nested: { email: "x@example.test" },
  });
  assert.deepStrictEqual(out, { terms_version: "1.0", source: "signup", plan: "free_beta" });
  const blob = JSON.stringify(out);
  for (const k of PII_KEYS) assert.ok(!new RegExp(`"${k}"`).test(blob), `pii key leaked: ${k}`);
  for (const k of Object.keys(out)) assert.ok(PROP_ALLOWLIST.has(k));
  // Allowlisted key with an email-like value is dropped
  assert.deepStrictEqual(sanitizeProps({ source: "user@example.test" }), {});
  assert.strictEqual(sanitizeUserId("person@example.test"), null);
  assert.strictEqual(sanitizeUserId("203.0.113.10"), null);
  assert.strictEqual(sanitizeUserId(BUYER_ID), BUYER_ID);
  for (const k of FORBIDDEN_PROP_KEYS) {
    assert.deepStrictEqual(sanitizeProps({ [k]: "x", terms_version: "1.0" }), { terms_version: "1.0" });
  }
});

test("track never writes PII keys, and billing events are no-ops while billing is off", async () => {
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET", body: opts.body && String(opts.body) });
    return { ok: true, status: 201, json: async () => ({}), text: async () => "", headers: { get: () => null } };
  };
  try {
    delete process.env.BILLING_ENABLED;
    await track("checkout_started", { userId: BUYER_ID, role: "buyer", props: { source: "signup_checkout", email: "x@example.test" } });
    await track("checkout_completed", { userId: BUYER_ID, role: "buyer" });
    await track("subscription_started", { userId: BUYER_ID, role: "buyer" });
    await track("subscription_canceled", { userId: BUYER_ID, role: "buyer" });
    await flushEvents();
    assert.strictEqual(calls.length, 0, "billing events must not touch the network while billing is off");

    await track("signup_completed", {
      userId: BUYER_ID,
      role: "buyer",
      props: {
        source: "signup",
        email: "person@example.test",
        name: "Jane Q Example",
        ip: "203.0.113.10",
        address: "100 Example St",
      },
    });
    await flushEvents();
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].url.includes("/rest/v1/events"));
    assert.strictEqual(calls[0].method, "POST");
    const row = JSON.parse(calls[0].body);
    assert.strictEqual(row.event_type, "signup_completed");
    assert.strictEqual(row.user_id, BUYER_ID);
    assert.strictEqual(row.role, "buyer");
    assert.deepStrictEqual(row.props, { source: "signup" });
    const blob = JSON.stringify(row);
    for (const k of PII_KEYS) assert.ok(!new RegExp(`"${k}"`).test(blob), `stored pii key: ${k}`);
    assert.ok(!blob.includes("example.test"));
    assert.ok(!blob.includes("Jane"));
    assert.ok(!blob.includes("203.0.113"));
    assert.ok(!blob.includes("Example St"));
  } finally {
    global.fetch = orig;
  }
});

test("track failures never throw to the caller", async () => {
  const orig = global.fetch;
  global.fetch = async () => { throw new Error("events table down"); };
  try {
    await assert.doesNotReject(() => track("signup_completed", { userId: BUYER_ID, role: "buyer" }));
    await flushEvents();
  } finally {
    global.fetch = orig;
  }
});

async function callMetrics(body, headers = {}) {
  const orig = global.fetch;
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || "GET" });
    const ok = (j, s = 200, hdrs = {}) => ({
      ok: s < 400, status: s,
      headers: { get: (k) => hdrs[String(k).toLowerCase()] || null },
      json: async () => j, text: async () => JSON.stringify(j),
    });
    const auth = (opts.headers && (opts.headers.authorization || opts.headers.Authorization)) || "";
    const token = auth.replace(/^Bearer\s+/i, "");
    if (u.includes("/auth/v1/user")) {
      if (token === "admin") return ok({ id: ADMIN_ID });
      if (token === "buyer") return ok({ id: BUYER_ID });
      return ok({ message: "invalid JWT" }, 401);
    }
    if (u.includes("/rest/v1/profiles") && u.includes("select=role")) {
      const m = u.match(/id=eq\.([^&]+)/);
      const id = m && decodeURIComponent(m[1]);
      if (id === ADMIN_ID) return ok([{ role: "admin" }]);
      if (id === BUYER_ID) return ok([{ role: "buyer" }]);
      return ok([]);
    }
    if (u.includes("/rest/v1/events")) {
      return ok([
        { role: "buyer", created_at: "2026-11-27T12:00:00.000Z" },
        { role: "buyer", created_at: "2026-11-28T12:00:00.000Z" },
        { role: "realtor", created_at: "2026-11-28T15:00:00.000Z" },
        { email: "should-not-be-selected@example.test", name: "nope" },
      ]);
    }
    if (u.includes("/rest/v1/profiles?select=id")) return ok([{ id: ADMIN_ID }], 200, { "content-range": "0-0/12" });
    if (u.includes("/rest/v1/inspection_reports")) return ok([{ id: "r1" }], 200, { "content-range": "0-0/5" });
    if (u.includes("/rest/v1/reports")) {
      throw new Error("must not query the mistyped reports table");
    }
    return ok([]);
  };
  try {
    delete require.cache[require.resolve("../api/metrics")];
    const res = mkRes();
    await require("../api/metrics")({ method: "POST", body, headers }, res);
    return { res, calls };
  } finally {
    global.fetch = orig;
  }
}

test("kpis requires admin and returns aggregate counts only (no PII)", async () => {
  let { res } = await callMetrics({ action: "kpis" }, {});
  assert.strictEqual(res.code, 401);

  ({ res } = await callMetrics({ action: "kpis" }, { authorization: "Bearer buyer" }));
  assert.strictEqual(res.code, 403);
  assert.ok(!res.body || !("total_users" in res.body));

  const { res: ok, calls } = await callMetrics({ action: "kpis" }, { authorization: "Bearer admin" });
  assert.strictEqual(ok.code, 200);
  assert.strictEqual(ok.body.total_users, 12);
  assert.strictEqual(ok.body.reports_analyzed, 5);
  assert.ok(Array.isArray(ok.body.signups_by_role_daily));
  assert.ok(Array.isArray(ok.body.signups_by_role_weekly));
  const dailyBuyer27 = ok.body.signups_by_role_daily.find((r) => r.date === "2026-11-27" && r.role === "buyer");
  assert.ok(dailyBuyer27 && dailyBuyer27.count === 1);
  const daily28 = ok.body.signups_by_role_daily.filter((r) => r.date === "2026-11-28");
  assert.strictEqual(daily28.length, 2);

  const blob = JSON.stringify(ok.body);
  for (const k of PII_KEYS) assert.ok(!new RegExp(`"${k}"`).test(blob), `metrics returned pii key: ${k}`);
  assert.ok(!blob.includes("example.test"));
  assert.ok(!("users" in ok.body), "per-user list must not be returned");
  assert.deepStrictEqual(Object.keys(ok.body).sort(), [
    "reports_analyzed", "signups_by_role_daily", "signups_by_role_weekly", "total_users",
  ]);

  assert.ok(calls.some((c) => c.url.includes("inspection_reports")), "must query inspection_reports");
  assert.ok(!calls.some((c) => /\/rest\/v1\/reports(\?|$)/.test(c.url)), "must not query mistyped reports table");
  assert.ok(calls.some((c) => c.url.includes("/rest/v1/events") && c.url.includes("signup_completed")));
  // Event query must not request PII columns
  const ev = calls.find((c) => c.url.includes("/rest/v1/events"));
  assert.ok(ev.url.includes("select=role,created_at"));
  assert.ok(!ev.url.includes("email") && !ev.url.includes("user_id") && !ev.url.includes("props"));
});

async function callAuth(body, { eventsFail = false, eventsCalls } = {}) {
  const orig = global.fetch;
  const calls = eventsCalls || [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const rec = { url: u, method: opts.method || "GET", body: opts.body && String(opts.body) };
    calls.push(rec);
    const ok = (j, s = 200) => ({
      ok: s < 400, status: s,
      headers: { get: () => null },
      json: async () => j, text: async () => JSON.stringify(j),
    });
    if (u.includes("/auth/v1/user")) {
      const auth = (opts.headers && (opts.headers.authorization || opts.headers.Authorization)) || "";
      const token = auth.replace(/^Bearer\s+/i, "");
      if (token === "valid") return ok({ id: BUYER_ID });
      return ok({ message: "invalid JWT" }, 401);
    }
    if (u.includes("/auth/v1/admin/users") && (opts.method || "GET") === "POST") return ok({ id: NEW_USER_ID });
    if (u.includes("/rest/v1/profiles") && (opts.method || "GET") === "POST") return ok([], 201);
    if (u.includes("/rest/v1/profiles") && (opts.method || "GET") === "PATCH") return ok([], 204);
    if (u.includes("/rest/v1/events")) {
      if (eventsFail) throw new Error("events insert exploded");
      return ok([], 201);
    }
    return ok([]);
  };
  try {
    delete require.cache[require.resolve("../api/auth")];
    const res = mkRes();
    await require("../api/auth")({ method: "POST", body, headers: { authorization: body.token ? `Bearer ${body.token}` : "" } }, res);
    await flushEvents();
    return { res, calls };
  } finally {
    global.fetch = orig;
  }
}

test("signup emits signup_completed and terms_accepted without PII; track failure does not break signup", async () => {
  const { res, calls } = await callAuth({
    action: "signup", email: "person@example.test", password: "secret", name: "Jane Q Example", role: "buyer",
  });
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(res.body, { success: true });
  const eventPosts = calls.filter((c) => c.url.includes("/rest/v1/events") && c.method === "POST");
  assert.strictEqual(eventPosts.length, 2);
  const types = eventPosts.map((c) => JSON.parse(c.body).event_type).sort();
  assert.deepStrictEqual(types, ["signup_completed", "terms_accepted"]);
  for (const c of eventPosts) {
    const row = JSON.parse(c.body);
    assert.strictEqual(row.user_id, NEW_USER_ID);
    assert.strictEqual(row.role, "buyer");
    const blob = JSON.stringify(row);
    for (const k of PII_KEYS) assert.ok(!new RegExp(`"${k}"`).test(blob), `signup event stored pii key: ${k}`);
    assert.ok(!blob.includes("example.test"));
    assert.ok(!blob.includes("Jane"));
    assert.ok(!blob.includes("secret"));
  }

  const failed = await callAuth({
    action: "signup", email: "person@example.test", password: "secret", name: "Jane Q Example", role: "buyer",
  }, { eventsFail: true });
  assert.strictEqual(failed.res.code, 200);
  assert.deepStrictEqual(failed.res.body, { success: true });

  const terms = await callAuth({ action: "accept_terms", token: "valid" });
  assert.strictEqual(terms.res.code, 200);
  const termEvents = terms.calls.filter((c) => c.url.includes("/rest/v1/events") && c.method === "POST");
  assert.strictEqual(termEvents.length, 1);
  assert.strictEqual(JSON.parse(termEvents[0].body).event_type, "terms_accepted");
  assert.ok(!JSON.stringify(termEvents[0].body).includes("example.test"));
});

test("billing checkout track is a no-op (no network) while billing is off", async () => {
  delete require.cache[require.resolve("../api/billing")];
  delete require.cache[require.resolve("../server/billing")];
  delete process.env.BILLING_ENABLED;
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  process.env.SUPABASE_URL = "http://sb.local";
  process.env.SUPABASE_SERVICE_KEY = "svc";
  let fetched = 0;
  const orig = global.fetch;
  global.fetch = async () => { fetched++; throw new Error("network call while billing off"); };
  try {
    const res = mkRes();
    await require("../api/billing")({ method: "POST", body: { action: "signup_checkout", role: "buyer", email: "t@example.test" }, headers: {} }, res);
    await flushEvents();
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.freeBeta, true);
    assert.strictEqual(fetched, 0);
  } finally {
    global.fetch = orig;
  }
});
