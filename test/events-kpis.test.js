// Privacy-safe signup KPI tracking: no PII stored or returned; track failures never break signup.
const test = require("node:test");
const assert = require("node:assert");
const {
  track, flushEvents, sanitizeProps, sanitizeUserId, userRef, PROP_ALLOWLIST, FORBIDDEN_PROP_KEYS,
} = require("../server/events");
const crypto = require("node:crypto");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "svc";
delete process.env.BILLING_ENABLED;
for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) {
  if (!process.env[k]) process.env[k] = crypto.randomBytes(32).toString("base64");
}
const { publicId } = require("../server/privacy/crypto");

const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BUYER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NEW_USER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const MAIN_METRICS_447E77B = "const { noStore } = require(\"../server/http\");\n// /api/metrics \u2014 engagement metrics.\n//   action \"ping\"  : any signed-in user; accrues active session time (visible-tab heartbeat).\n//   action \"kpis\"  : ADMIN only; returns per-user engagement data for the Insights page.\nmodule.exports = async function handler(req, res) {\n  noStore(res);\n  const SB = process.env.SUPABASE_URL;\n  const SK = process.env.SUPABASE_SERVICE_KEY;\n  if (req.method !== \"POST\") return res.status(405).json({ error: \"Method not allowed\" });\n  if (!SB || !SK) return res.status(500).json({ error: \"Server is not configured.\" });\n\n  const token = (req.headers.authorization || \"\").replace(\"Bearer \", \"\");\n  if (!token) return res.status(401).json({ error: \"Login required.\" });\n  const { action } = req.body || {};\n\n  // Verify the caller.\n  let userId;\n  try {\n    const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SK, Authorization: `Bearer ${token}` } });\n    const ud = await u.json();\n    if (!u.ok || !ud?.id) return res.status(401).json({ error: \"Session expired. Please sign back in.\" });\n    userId = ud.id;\n  } catch (e) { return res.status(401).json({ error: \"Could not verify session.\" }); }\n\n  // \u2500\u2500 Heartbeat: accrue active time (delta since last_seen, capped at 2 min so idle/closed gaps don't count) \u2500\u2500\n  if (action === \"ping\") {\n    try {\n      const pr = await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}&select=active_seconds,last_seen_at`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });\n      const p = (await pr.json())[0] || {};\n      const now = Date.now();\n      const last = p.last_seen_at ? new Date(p.last_seen_at).getTime() : now;\n      const delta = Math.min(Math.max(Math.round((now - last) / 1000), 0), 120);\n      await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}`, {\n        method: \"PATCH\",\n        headers: { \"Content-Type\": \"application/json\", apikey: SK, Authorization: `Bearer ${SK}`, Prefer: \"return=minimal\" },\n        body: JSON.stringify({ active_seconds: (p.active_seconds || 0) + delta, last_seen_at: new Date(now).toISOString() }),\n      });\n    } catch (e) { console.error(\"ping error:\", e.message); }\n    return res.status(200).json({ ok: true });\n  }\n\n  // \u2500\u2500 KPIs: admin only \u2500\u2500\n  if (action === \"kpis\") {\n    let role = null;\n    try {\n      const r = await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}&select=role`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });\n      role = (await r.json())[0]?.role || null;\n    } catch (e) { console.error(\"kpis role error:\", e.message); }\n    if (role !== \"admin\") return res.status(403).json({ error: \"Admin access required.\" });\n\n    try {\n      const pr = await fetch(`${SB}/rest/v1/profiles?select=id,email,name,role,created_at,subscription_status,login_count,session_count,active_seconds,last_login_at,last_seen_at,outreach_sent,outreach_batches`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });\n      const profiles = await pr.json();\n\n      // reports uploaded per user\n      const repMap = {};\n      try {\n        const rr = await fetch(`${SB}/rest/v1/inspection_reports?select=submitted_by&limit=10000`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });\n        const reps = await rr.json();\n        if (Array.isArray(reps)) for (const r of reps) { if (r.submitted_by) repMap[r.submitted_by] = (repMap[r.submitted_by] || 0) + 1; }\n      } catch (e) { console.error(\"kpis reports error:\", e.message); }\n\n      const users = (Array.isArray(profiles) ? profiles : []).map(p => ({\n        email: p.email, name: p.name, role: p.role, created_at: p.created_at, subscription_status: p.subscription_status,\n        login_count: p.login_count || 0,\n        avg_session_seconds: p.session_count ? Math.round((p.active_seconds || 0) / p.session_count) : 0,\n        active_seconds: p.active_seconds || 0,\n        last_login_at: p.last_login_at, last_seen_at: p.last_seen_at,\n        outreach_sent: p.outreach_sent || 0, outreach_batches: p.outreach_batches || 0,\n        reports_count: repMap[p.id] || 0,\n      }));\n      return res.status(200).json({ users });\n    } catch (e) { console.error(\"kpis error:\", e.message); return res.status(500).json({ error: \"Could not load metrics.\" }); }\n  }\n\n  return res.status(400).json({ error: \"Unknown action.\" });\n};\n";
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
  // Stored ref is the HMAC pseudonym, never the raw auth uuid.
  assert.match(userRef(BUYER_ID), /^usr_[A-Za-z0-9_-]{22}$/);
  assert.strictEqual(userRef(BUYER_ID), publicId("usr", BUYER_ID));
  assert.strictEqual(userRef("person@example.test"), null);
  const savedKey = process.env.PUBLIC_ID_HMAC_KEY_B64;
  delete process.env.PUBLIC_ID_HMAC_KEY_B64;
  assert.strictEqual(userRef(BUYER_ID), null, "missing HMAC key must not fall back to the raw uuid");
  process.env.PUBLIC_ID_HMAC_KEY_B64 = savedKey;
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
    assert.strictEqual(row.user_ref, publicId("usr", BUYER_ID));
    assert.ok(!("user_id" in row));
    assert.ok(!JSON.stringify(row).includes(BUYER_ID), "raw auth uuid must not be stored");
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
    if (u.includes("/rest/v1/profiles?select=id,")) {
      return ok([
        { id: ADMIN_ID, email: "admin.synthetic@example.test", name: "Synthetic Admin", role: "admin", created_at: "2026-11-01T00:00:00.000Z", subscription_status: "free_beta", login_count: 3, session_count: 2, active_seconds: 100 },
        { id: BUYER_ID, email: "buyer.synthetic@example.test", name: "Synthetic Buyer", role: "buyer", created_at: "2026-11-27T12:00:00.000Z", subscription_status: "free_beta", login_count: 1, session_count: 1, active_seconds: 40 },
      ]);
    }
    if (u.includes("/rest/v1/profiles?select=id")) return ok([{ id: ADMIN_ID }], 200, { "content-range": "0-0/12" });
    if (u.includes("/rest/v1/inspection_reports")) return ok([{ submitted_by: BUYER_ID, id: "r1" }], 200, { "content-range": "0-0/5" });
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
  // Kept name for history; behavior now follows the owner's Dec 14 decision: main's kpis response is
  // returned unchanged (including its admin-only users list) and aggregates are added under `aggregates`.
  let { res } = await callMetrics({ action: "kpis" }, {});
  assert.strictEqual(res.code, 401);
  assert.ok(!res.body || !("aggregates" in res.body));

  ({ res } = await callMetrics({ action: "kpis" }, { authorization: "Bearer buyer" }));
  assert.strictEqual(res.code, 403);
  assert.ok(!res.body || !("aggregates" in res.body));
  assert.ok(!res.body || !("users" in res.body));

  const { res: ok, calls } = await callMetrics({ action: "kpis" }, { authorization: "Bearer admin" });
  assert.strictEqual(ok.code, 200);
  const agg = ok.body.aggregates;
  assert.ok(agg, "aggregates key missing");
  assert.strictEqual(agg.total_users, 12);
  assert.strictEqual(agg.reports_analyzed, 5);
  assert.ok(Array.isArray(agg.signups_by_role_daily));
  assert.ok(Array.isArray(agg.signups_by_role_weekly));
  const dailyBuyer27 = agg.signups_by_role_daily.find((r) => r.date === "2026-11-27" && r.role === "buyer");
  // k >= 10: a cell with 1 signup is suppressed.
  assert.ok(dailyBuyer27 && dailyBuyer27.count === "<10");
  const daily28 = agg.signups_by_role_daily.filter((r) => r.date === "2026-11-28");
  assert.strictEqual(daily28.length, 2);

  // Aggregates themselves carry no PII.
  const blob = JSON.stringify(agg);
  for (const k of PII_KEYS) assert.ok(!new RegExp(`"${k}"`).test(blob), `aggregates returned pii key: ${k}`);
  assert.ok(!blob.includes("example.test"));
  assert.deepStrictEqual(Object.keys(agg).sort(), [
    "k", "reports_analyzed", "signups_by_role_daily", "signups_by_role_weekly", "total_users", "truncated",
  ]);
  assert.strictEqual(agg.truncated, false);

  assert.ok(calls.some((c) => c.url.includes("inspection_reports")), "must query inspection_reports");
  assert.ok(!calls.some((c) => /\/rest\/v1\/reports(\?|$)/.test(c.url)), "must not query mistyped reports table");
  assert.ok(calls.some((c) => c.url.includes("/rest/v1/events") && c.url.includes("signup_completed")));
  const ev = calls.find((c) => c.url.includes("/rest/v1/events"));
  assert.ok(ev.url.includes("select=role,created_at"));
  assert.ok(!ev.url.includes("email") && !ev.url.includes("user_ref") && !ev.url.includes("props"));
});

test("merged kpis response keeps every field main's Insights reads and adds aggregates; non-admins get main's 401/403 exactly", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { execFileSync } = require("node:child_process");
  // Load main's original api/metrics.js (origin/main if fetched, else the copy committed on this branch's base).
  const repo = path.join(__dirname, "..");
  let mainSrc = null;
  // Always the PRE-KPI main (447e77b). Never origin/main: since PR #2 merged, origin/main's metrics.js
  // already contains the KPI wrapper, so comparing against it compares the handler with itself.
  for (const ref of ["447e77b"]) {
    try { mainSrc = execFileSync("git", ["show", `${ref}:api/metrics.js`], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] }).toString(); break; } catch (_) {}
  }
  if (!mainSrc) {
    // No git history available (e.g. a source archive): use main 447e77b's api/metrics.js verbatim.
    mainSrc = MAIN_METRICS_447E77B;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kpi-main-metrics-"));
  const mainFile = path.join(dir, "metrics.js");
  // main's metrics requires ../server/http relative to api/, so place the copy under a temp api/ with a server link.
  fs.mkdirSync(path.join(dir, "api"));
  fs.symlinkSync(path.join(repo, "server"), path.join(dir, "server"));
  const mainPath = path.join(dir, "api", "metrics.js");
  fs.writeFileSync(mainPath, mainSrc);

  async function runMain(body, headers) {
    const orig = global.fetch;
    const stub = [];
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      stub.push(u);
      const ok = (j, s = 200, hdrs = {}) => ({ ok: s < 400, status: s, headers: { get: (k) => hdrs[String(k).toLowerCase()] || null }, json: async () => j, text: async () => JSON.stringify(j) });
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
      if (u.includes("/rest/v1/profiles?select=id,")) {
        return ok([
          { id: ADMIN_ID, email: "admin.synthetic@example.test", name: "Synthetic Admin", role: "admin", created_at: "2026-11-01T00:00:00.000Z", subscription_status: "free_beta", login_count: 3, session_count: 2, active_seconds: 100 },
          { id: BUYER_ID, email: "buyer.synthetic@example.test", name: "Synthetic Buyer", role: "buyer", created_at: "2026-11-27T12:00:00.000Z", subscription_status: "free_beta", login_count: 1, session_count: 1, active_seconds: 40 },
        ]);
      }
      if (u.includes("/rest/v1/inspection_reports")) return ok([{ submitted_by: BUYER_ID, id: "r1" }]);
      return ok([]);
    };
    try {
      delete require.cache[require.resolve(mainPath)];
      const res = mkRes();
      await require(mainPath)({ method: "POST", body, headers }, res);
      return res;
    } finally { global.fetch = orig; }
  }

  try {
    const adminHeaders = { authorization: "Bearer admin" };
    const mainRes = await runMain({ action: "kpis" }, adminHeaders);
    const { res: merged, calls } = await callMetrics({ action: "kpis" }, adminHeaders);
    assert.strictEqual(mainRes.code, 200);
    assert.strictEqual(merged.code, 200);
    assert.ok(Array.isArray(mainRes.body.users) && mainRes.body.users.length === 2);
    // Every top-level field and every per-user field main returns is present and identical.
    for (const k of Object.keys(mainRes.body)) assert.deepStrictEqual(merged.body[k], mainRes.body[k], `main field changed: ${k}`);
    assert.deepStrictEqual(Object.keys(merged.body).sort(), [...Object.keys(mainRes.body), "aggregates"].sort());
    const FRONTEND_USER_FIELDS = ["email", "name", "role", "created_at", "login_count", "avg_session_seconds", "active_seconds", "last_login_at", "last_seen_at", "outreach_sent", "outreach_batches", "reports_count"];
    for (const u of merged.body.users) for (const f of FRONTEND_USER_FIELDS) assert.ok(f in u, `Insights field missing: ${f}`);
    assert.ok(merged.body.aggregates && typeof merged.body.aggregates.total_users === "number");
    assert.strictEqual(merged.headers["Cache-Control"], "no-store");
    // main's handler ran: its per-user reports query happened.
    assert.ok(calls.some((c) => c.url.includes("/rest/v1/inspection_reports?select=submitted_by")));

    for (const [headers, expected] of [[{}, 401], [{ authorization: "Bearer buyer" }, 403], [{ authorization: "Bearer junk" }, 401]]) {
      const m = await runMain({ action: "kpis" }, headers);
      const { res: b, calls: bc } = await callMetrics({ action: "kpis" }, headers);
      assert.strictEqual(m.code, expected);
      assert.strictEqual(b.code, m.code);
      assert.deepStrictEqual(b.body, m.body);
      assert.ok(!("aggregates" in b.body), "non-200 must not include aggregates");
      assert.ok(!bc.some((c) => c.url.includes("/rest/v1/events")), "no aggregate queries for rejected callers");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.needsEmailConfirmation, true);
  const eventPosts = calls.filter((c) => c.url.includes("/rest/v1/events") && c.method === "POST");
  assert.strictEqual(eventPosts.length, 2);
  const types = eventPosts.map((c) => JSON.parse(c.body).event_type).sort();
  assert.deepStrictEqual(types, ["signup_completed", "terms_accepted"]);
  for (const c of eventPosts) {
    const row = JSON.parse(c.body);
    assert.strictEqual(row.user_ref, publicId("usr", NEW_USER_ID));
    assert.ok(!JSON.stringify(row).includes(NEW_USER_ID), "raw auth uuid must not be stored");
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
  assert.strictEqual(failed.res.body.success, true);
  assert.strictEqual(failed.res.body.needsEmailConfirmation, true);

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

test("props drop free text, licenses, and non-public report ids; report_analyzed keeps only rpt_ ids", async () => {
  assert.deepStrictEqual(sanitizeProps({ source: "Jane Example", terms_version: "HI-44120", plan: "1 Main St", report_public_id: "11111111-1111-4111-8111-111111111111" }), {});
  assert.deepStrictEqual(sanitizeProps({ report_public_id: "rpt_abcdefghijklmnopqrstuv", source: "analyze", saved: true }), { report_public_id: "rpt_abcdefghijklmnopqrstuv", source: "analyze", saved: true });
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url, opts = {}) => { calls.push({ url: String(url), body: opts.body && String(opts.body) }); return { ok: true, status: 201, json: async () => ({}), text: async () => "" }; };
  try {
    await track("report_analyzed", { userId: BUYER_ID, role: "buyer", props: { source: "analyze", saved: true, report_public_id: "rpt_abcdefghijklmnopqrstuv", license_no: "HI-44120", address: "100 Example St" } });
    await flushEvents();
    const row = JSON.parse(calls.find((c) => c.url.includes("/rest/v1/events")).body);
    assert.deepStrictEqual(row.props, { source: "analyze", saved: true, report_public_id: "rpt_abcdefghijklmnopqrstuv" });
    const blob = JSON.stringify(row);
    assert.ok(!/HI-44120|Example St|license/.test(blob));
    assert.ok(!blob.includes(BUYER_ID));
  } finally { global.fetch = orig; }
});

test("report_analyzed is recorded after a successful analyze ingest, with only the rpt_ id and a hashed user ref", async () => {
  const crypto = require("node:crypto");
  const saved = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "http://sb.local", SUPABASE_SERVICE_KEY: "svc", ANTHROPIC_API_KEY: "x", AI_ANALYSIS_ENABLED: "true" });
  for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) process.env[k] = crypto.randomBytes(32).toString("base64");
  delete process.env.BILLING_ENABLED;
  const calls = [];
  const ok = (j, s = 200) => ({ ok: s < 400, status: s, headers: { get: () => null }, json: async () => j, text: async () => JSON.stringify(j) });
  const orig = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = String(url); const m = opts.method || "GET";
    calls.push({ url: u, method: m, body: opts.body && String(opts.body) });
    if (u.includes("/auth/v1/user")) return ok({ id: BUYER_ID, email: "buyer.person@example.test" });
    if (u.includes("/rest/v1/profiles") && m === "GET") return ok([{ id: BUYER_ID, role: "realtor", subscription_status: "free_beta", inspection_count: 0 }]);
    if (u.includes("api.anthropic.com")) return ok({ content: [{ type: "text", text: JSON.stringify({ trustScore: 80, summary: "Roof shows normal wear." }) }] });
    if (u.includes("/rest/v1/inspection_reports") && m === "POST") return ok([{}], 201);
    if (u.includes("/rest/v1/inspection_reports") && m === "PATCH") return ok([{}]);
    if (u.includes("/rest/v1/events")) return ok([], 201);
    return ok([]);
  };
  try {
    delete require.cache[require.resolve("../api/analyze")];
    const res = mkRes();
    await require("../api/analyze")({ method: "POST", headers: { authorization: "Bearer t" }, body: {
      mode: "analyze", reportText: "Roof shows wear and the water heater is aged. GFCI missing in the kitchen area.",
      inspectorName: "Synthetic Inspector", propertyAddress: "100 Example St, Testville, TX 00000", buyerEmail: "b@example.test",
    } }, res);
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.status, "needs_review");
    for (let i = 0; i < 20 && !calls.some((c) => c.url.includes("/rest/v1/events")); i++) await new Promise((r) => setTimeout(r, 10));
    await flushEvents();
    const ev = calls.filter((c) => c.url.includes("/rest/v1/events") && c.method === "POST");
    assert.strictEqual(ev.length, 1);
    const row = JSON.parse(ev[0].body);
    assert.strictEqual(row.event_type, "report_analyzed");
    assert.strictEqual(row.user_ref, publicId("usr", BUYER_ID));
    assert.strictEqual(row.role, "realtor");
    assert.strictEqual(row.props.report_public_id, res.body.reportPublicId);
    assert.match(row.props.report_public_id, /^rpt_[A-Za-z0-9_-]{22}$/);
    const blob = JSON.stringify(row);
    assert.ok(!blob.includes(BUYER_ID), "raw auth uuid stored");
    assert.ok(!/example\.test|Example St|Synthetic Inspector|license/i.test(blob));

    // A failed/disabled analyze records nothing.
    calls.length = 0;
    delete process.env.AI_ANALYSIS_ENABLED;
    delete require.cache[require.resolve("../api/analyze")];
    const res2 = mkRes();
    await require("../api/analyze")({ method: "POST", headers: { authorization: "Bearer t" }, body: { mode: "analyze", reportText: "Roof shows wear and the water heater is aged." } }, res2);
    assert.strictEqual(res2.code, 503);
    await new Promise((r) => setTimeout(r, 30));
    await flushEvents();
    assert.strictEqual(calls.filter((c) => c.url.includes("/rest/v1/events")).length, 0);
  } finally {
    global.fetch = orig;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("kpis aggregate path keeps no-store and main's ping path unchanged", async () => {
  const { res } = await callMetrics({ action: "kpis" }, { authorization: "Bearer admin" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.headers["Cache-Control"], "no-store");
  const ping = await callMetrics({ action: "ping" }, { authorization: "Bearer buyer" });
  assert.strictEqual(ping.res.code, 200);
  assert.strictEqual(ping.res.headers["Cache-Control"], "no-store");
});

test("0002_events migration is rerunnable (IF NOT EXISTS on table and both indexes)", () => {
  const fs = require("node:fs");
  const sql = fs.readFileSync(require("node:path").join(__dirname, "../db/migrations/0002_events.sql"), "utf8");
  assert.match(sql, /create table if not exists public\.events/);
  const idx = sql.match(/create index[^;]*;/g) || [];
  assert.strictEqual(idx.length, 2);
  for (const s of idx) assert.match(s, /create index if not exists/);
});

test("kpis aggregates suppress cells below k=10 with complementary suppression across day and week", async () => {
  const metricsPath = require.resolve("../api/metrics");
  // Build signup rows: use the suppression through the endpoint with a stub.
  const rows = [];
  const add = (role, day, n) => { for (let i = 0; i < n; i++) rows.push({ role, created_at: `${day}T10:00:00.000Z` }); };
  // Week of Mon 2026-11-23 .. Sun 2026-11-29
  add("buyer", "2026-11-24", 12);
  add("realtor", "2026-11-24", 3);   // small -> suppressed, complementary hides buyer's 12 that day
  add("buyer", "2026-11-25", 15);
  add("inspector", "2026-11-25", 11);
  // Next week: single role with 20 -> shown
  add("seller", "2026-12-01", 20);

  const orig = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const ok = (j, s = 200, hdrs = {}) => ({ ok: s < 400, status: s, headers: { get: (k) => hdrs[String(k).toLowerCase()] || null }, json: async () => j, text: async () => JSON.stringify(j) });
    const auth = (opts.headers && (opts.headers.authorization || opts.headers.Authorization)) || "";
    if (u.includes("/auth/v1/user")) return auth.includes("admin") ? ok({ id: ADMIN_ID }) : ok({}, 401);
    if (u.includes("/rest/v1/profiles") && u.includes("select=role")) return ok([{ role: "admin" }]);
    if (u.includes("/rest/v1/profiles?select=id,")) return ok([]);
    if (u.includes("/rest/v1/events")) {
      const off = Number((u.match(/offset=(\d+)/) || [])[1] || 0);
      const lim = Number((u.match(/limit=(\d+)/) || [])[1] || 1000);
      return ok(rows.slice(off, off + lim), 200, { "content-range": `${off}-${off}/${rows.length}` });
    }
    if (u.includes("/rest/v1/profiles?select=id")) return ok([], 200, { "content-range": "*/40" });
    if (u.includes("/rest/v1/inspection_reports")) return ok([], 200, { "content-range": "*/7" });
    return ok([]);
  };
  try {
    delete require.cache[metricsPath];
    const res = mkRes();
    await require("../api/metrics")({ method: "POST", body: { action: "kpis" }, headers: { authorization: "Bearer admin" } }, res);
    assert.strictEqual(res.code, 200);
    const agg = res.body.aggregates;
    const day = (d, r) => agg.signups_by_role_daily.find((c) => c.date === d && c.role === r);
    const wk = (w, r) => agg.signups_by_role_weekly.find((c) => c.week === w && c.role === r);
    assert.strictEqual(day("2026-11-24", "realtor").count, "<10");
    assert.strictEqual(day("2026-11-24", "buyer").count, "<10", "complementary suppression within the day");
    assert.strictEqual(day("2026-12-01", "seller").count, 20, "a lone large cell in its own week stays visible");
    const buyerWeek = agg.signups_by_role_weekly.find((c) => c.role === "buyer");
    assert.strictEqual(buyerWeek.count, "<10", "weekly cell hidden when one of its days is hidden");
    const realtorWeek = agg.signups_by_role_weekly.find((c) => c.role === "realtor");
    assert.strictEqual(realtorWeek.count, "<10");
    // Invariant: a hidden weekly role cell hides all of that role's daily cells in that week, so the
    // hidden weekly value cannot be rebuilt by summing shown days.
    const weekOfDate = (d) => { const x = new Date(`${d}T00:00:00Z`); const day = x.getUTCDay() || 7; x.setUTCDate(x.getUTCDate() + 4 - day); const ys = new Date(Date.UTC(x.getUTCFullYear(), 0, 1)); return `${x.getUTCFullYear()}-W${String(Math.ceil((((x - ys) / 86400000) + 1) / 7)).padStart(2, "0")}`; };
    for (const w of agg.signups_by_role_weekly.filter((c) => c.count === "<10")) {
      for (const d of agg.signups_by_role_daily.filter((c) => c.role === w.role && weekOfDate(c.date) === w.week)) assert.strictEqual(d.count, "<10");
    }
    // Invariant: no day or week has exactly one suppressed cell (complementary suppression).
    for (const key of ["date", "week"]) {
      const list = key === "date" ? agg.signups_by_role_daily : agg.signups_by_role_weekly;
      const groups = new Map();
      for (const c of list) groups.set(c[key], [...(groups.get(c[key]) || []), c]);
      for (const g of groups.values()) assert.notStrictEqual(g.filter((c) => c.count === "<10").length, 1);
    }
    for (const c of [...agg.signups_by_role_daily, ...agg.signups_by_role_weekly]) assert.ok(c.count === "<10" || c.count === 0 || c.count >= 10);
    assert.strictEqual(agg.total_users, 40);
    assert.strictEqual(agg.reports_analyzed, 7);
    assert.ok(Array.isArray(res.body.users));
  } finally { global.fetch = orig; }
});

test("kpis pages past the 1000-row page size and reports aggregate query failures explicitly", async () => {
  const rows = Array.from({ length: 2300 }, (_, i) => ({ role: "buyer", created_at: `2026-10-${String((i % 27) + 1).padStart(2, "0")}T10:00:00.000Z` }));
  let failEvents = false;
  let eventPages = 0;
  const orig = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const ok = (j, s = 200, hdrs = {}) => ({ ok: s < 400, status: s, headers: { get: (k) => hdrs[String(k).toLowerCase()] || null }, json: async () => j, text: async () => JSON.stringify(j) });
    const auth = (opts.headers && (opts.headers.authorization || opts.headers.Authorization)) || "";
    if (u.includes("/auth/v1/user")) return auth.includes("admin") ? ok({ id: ADMIN_ID }) : ok({}, 401);
    if (u.includes("/rest/v1/profiles") && u.includes("select=role")) return ok([{ role: "admin" }]);
    if (u.includes("/rest/v1/profiles?select=id,")) return ok([{ id: BUYER_ID, email: "buyer.synthetic@example.test", name: "Synthetic Buyer", role: "buyer" }]);
    if (u.includes("/rest/v1/events")) {
      eventPages++;
      if (failEvents) return ok({ message: "boom" }, 500);
      const off = Number((u.match(/offset=(\d+)/) || [])[1] || 0);
      const lim = Number((u.match(/limit=(\d+)/) || [])[1] || 1000);
      return ok(rows.slice(off, off + lim));
    }
    if (u.includes("/rest/v1/profiles?select=id")) return ok([], 200, { "content-range": "*/40" });
    if (u.includes("/rest/v1/inspection_reports?status")) return ok([], 200, { "content-range": "*/7" });
    if (u.includes("/rest/v1/inspection_reports")) return ok([]);
    return ok([]);
  };
  try {
    delete require.cache[require.resolve("../api/metrics")];
    let res = mkRes();
    await require("../api/metrics")({ method: "POST", body: { action: "kpis" }, headers: { authorization: "Bearer admin" } }, res);
    assert.strictEqual(res.code, 200);
    assert.ok(eventPages >= 3, `expected paging, got ${eventPages} requests`);
    const total = res.body.aggregates.signups_by_role_weekly.reduce((s, c) => s + (typeof c.count === "number" ? c.count : 0), 0);
    assert.strictEqual(total, 2300, "all pages counted");
    assert.strictEqual(res.body.aggregates.truncated, false);

    failEvents = true;
    res = mkRes();
    await require("../api/metrics")({ method: "POST", body: { action: "kpis" }, headers: { authorization: "Bearer admin" } }, res);
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.aggregates, null);
    assert.strictEqual(res.body.aggregatesError, "EVENTS_QUERY_FAILED");
    assert.strictEqual(res.body.users.length, 1, "main's users list unchanged on aggregate failure");
  } finally { global.fetch = orig; }
});

test("track waits for the write (bounded) and never rejects; deletion helper only accepts usr_ refs", async () => {
  const orig = global.fetch;
  let resolveWrite;
  global.fetch = async () => new Promise((r) => { resolveWrite = () => r({ ok: true, status: 201, json: async () => [], text: async () => "" }); });
  const prev = process.env.EVENTS_TRACK_TIMEOUT_MS;
  process.env.EVENTS_TRACK_TIMEOUT_MS = "50";
  try {
    const t0 = Date.now();
    await assert.doesNotReject(() => track("signup_completed", { userId: BUYER_ID, role: "buyer" }));
    assert.ok(Date.now() - t0 < 1000, "timeout bounds the wait");
    if (resolveWrite) resolveWrite();
    await flushEvents();
  } finally {
    global.fetch = orig;
    if (prev === undefined) delete process.env.EVENTS_TRACK_TIMEOUT_MS; else process.env.EVENTS_TRACK_TIMEOUT_MS = prev;
  }

  const { deleteEventsForUserRef, countEventsForUserRef, purgeEventsOlderThanMaxAge, userRef } = require("../server/events");
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET" });
    return { ok: true, status: 200, headers: { get: () => "0-0/2" }, json: async () => [{ id: 1 }, { id: 2 }], text: async () => "" };
  };
  try {
    const bad = await deleteEventsForUserRef(BUYER_ID);
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(calls.length, 0, "raw uuid must be rejected before any request");
    const ref = userRef(BUYER_ID);
    const del = await deleteEventsForUserRef(ref);
    assert.deepStrictEqual(del, { ok: true, deleted: 2 });
    assert.ok(calls[0].method === "DELETE" && calls[0].url.includes(`user_ref=eq.${ref}`));
    const cnt = await countEventsForUserRef(ref);
    assert.strictEqual(cnt.count, 2);
    delete process.env.EVENTS_RETENTION_PURGE_ENABLED;
    delete process.env.EVENTS_MAX_AGE_DAYS;
    const off = await purgeEventsOlderThanMaxAge({ dryRun: false });
    assert.strictEqual(off.enabled, false);
    assert.ok(!calls.some((c, i) => i > 1 && c.method === "DELETE"), "purge disabled by default");
  } finally { global.fetch = orig; }
});

// ── QA hold on 97cdd90: bounded, isolated KPI background work ──
const VERCEL_CTX_SYM = Symbol.for("@vercel/request-context");
function withVercelContext(fn) {
  const held = [];
  const prev = globalThis[VERCEL_CTX_SYM];
  globalThis[VERCEL_CTX_SYM] = { get: () => ({ waitUntil: (p) => held.push(p) }) };
  return Promise.resolve().then(() => fn(held)).finally(() => {
    if (prev === undefined) delete globalThis[VERCEL_CTX_SYM]; else globalThis[VERCEL_CTX_SYM] = prev;
  });
}
function analyzeFetchMock({ hangLookupFor = null, events = [] } = {}) {
  const ok = (j, s = 200) => ({ ok: s < 400, status: s, headers: { get: () => null }, json: async () => j, text: async () => JSON.stringify(j) });
  const authCalls = new Map();
  return async (url, opts = {}) => {
    const u = String(url); const m = opts.method || "GET";
    const auth = String((opts.headers && (opts.headers.authorization || opts.headers.Authorization)) || "").replace(/^Bearer\s+/i, "");
    if (u.includes("/auth/v1/user")) {
      const n = (authCalls.get(auth) || 0) + 1; authCalls.set(auth, n);
      // The inner handler's own auth check succeeds; the KPI lookup (a later call for the same token) may hang.
      if (hangLookupFor && hangLookupFor.has(auth) && n > 1) return new Promise(() => {});
      return ok({ id: BUYER_ID, email: "buyer.person@example.test" });
    }
    if (u.includes("/rest/v1/profiles") && m === "GET") return ok([{ id: BUYER_ID, role: "buyer", subscription_status: "free_beta", inspection_count: 0 }]);
    if (u.includes("api.anthropic.com")) return ok({ content: [{ type: "text", text: JSON.stringify({ trustScore: 80, summary: "Roof shows normal wear." }) }] });
    if (u.includes("/rest/v1/inspection_reports")) return ok([{}], m === "POST" ? 201 : 200);
    if (u.includes("/rest/v1/events")) { events.push({ at: Date.now(), body: opts.body && String(opts.body) }); return ok([], 201); }
    return ok([]);
  };
}
const analyzeReq = (token) => ({ method: "POST", headers: { authorization: `Bearer ${token}` }, body: {
  mode: "analyze", reportText: "Roof shows wear and the water heater is aged. GFCI missing in the kitchen area.",
} });
async function withAnalyzeEnv(fn) {
  const saved = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "http://sb.local", SUPABASE_SERVICE_KEY: "svc", ANTHROPIC_API_KEY: "x", AI_ANALYSIS_ENABLED: "true", EVENTS_TRACK_TIMEOUT_MS: "300" });
  const orig = global.fetch;
  try { return await fn(); } finally {
    global.fetch = orig;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
const loadAnalyze = () => { delete require.cache[require.resolve("../api/analyze")]; return require("../api/analyze"); };

test("analyze: a hanging user lookup cannot hold the handler beyond the bound (fallback, no waitUntil)", () => withAnalyzeEnv(async () => {
  delete globalThis[VERCEL_CTX_SYM];
  const events = [];
  global.fetch = analyzeFetchMock({ hangLookupFor: new Set(["hang"]), events });
  const analyze = loadAnalyze();
  let sentAt = 0;
  const res = mkRes();
  const oj = res.json; res.json = function (b) { sentAt = Date.now(); return oj.call(this, b); };
  const t0 = Date.now();
  await analyze(analyzeReq("hang"), res);
  const elapsed = Date.now() - t0;
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.ok(sentAt && sentAt - t0 < 1000, "response is sent");
  assert.ok(elapsed < 1500, `handler held ${elapsed}ms; bound is lookup 300ms + write 300ms`);
  // After the lookup bound the event is still recorded, without a user ref.
  for (let i = 0; i < 50 && !events.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(events.length, 1);
  assert.strictEqual(JSON.parse(events[0].body).user_ref, null);
}));

test("analyze: on Vercel the lookup+track chain goes to waitUntil and the handler returns right after responding", () => withAnalyzeEnv(async () => {
  const events = [];
  global.fetch = analyzeFetchMock({ hangLookupFor: new Set(["hang"]), events });
  await withVercelContext(async (held) => {
    const analyze = loadAnalyze();
    const res = mkRes();
    const t0 = Date.now();
    await analyze(analyzeReq("hang"), res);
    const elapsed = Date.now() - t0;
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert.ok(elapsed < 250, `handler waited ${elapsed}ms although waitUntil was available`);
    assert.strictEqual(held.length, 1, "chain registered with waitUntil");
    // The registered chain itself is bounded: it settles after the lookup timeout and still writes the event.
    const r = await Promise.race([Promise.allSettled(held).then(() => "settled"), new Promise((r) => setTimeout(() => r("hung"), 1500))]);
    assert.strictEqual(r, "settled");
    assert.strictEqual(events.length, 1);
  });
}));

test("analyze: KPI background work is per-request; a hung lookup in one request does not delay another", () => withAnalyzeEnv(async () => {
  delete globalThis[VERCEL_CTX_SYM];
  global.fetch = analyzeFetchMock({ hangLookupFor: new Set(["hang"]) });
  const analyze = loadAnalyze();
  const resA = mkRes();
  const a = analyze(analyzeReq("hang"), resA);
  await new Promise((r) => setTimeout(r, 50)); // A is now stuck in its post-response lookup
  const resB = mkRes();
  const t0 = Date.now();
  await analyze(analyzeReq("fast"), resB);
  const bMs = Date.now() - t0;
  assert.strictEqual(resB.code, 200, JSON.stringify(resB.body));
  assert.ok(bMs < 250, `request B waited ${bMs}ms on request A's hung lookup`);
  const ta = Date.now();
  await a;
  assert.ok(Date.now() - ta < 1500);
  assert.strictEqual(resA.code, 200);
}));

test("signup: the two KPI events are written in parallel under one bounded wait", async () => {
  const saved = process.env.EVENTS_TRACK_TIMEOUT_MS;
  process.env.EVENTS_TRACK_TIMEOUT_MS = "300";
  delete globalThis[VERCEL_CTX_SYM];
  const orig = global.fetch;
  const starts = [];
  const ok = (j, s = 200) => ({ ok: s < 400, status: s, headers: { get: () => null }, json: async () => j, text: async () => JSON.stringify(j) });
  global.fetch = async (url, opts = {}) => {
    const u = String(url); const m = opts.method || "GET";
    if (u.includes("/rest/v1/events")) { starts.push(Date.now()); return new Promise(() => {}); } // events table hangs
    if (u.includes("/auth/v1/admin/users") && m === "POST") return ok({ id: NEW_USER_ID });
    if (u.includes("/rest/v1/profiles")) return ok([], m === "POST" ? 201 : 204);
    return ok([]);
  };
  try {
    delete require.cache[require.resolve("../api/auth")];
    const res = mkRes();
    const t0 = Date.now();
    await require("../api/auth")({ method: "POST", headers: {}, body: { action: "signup", email: "person@example.test", password: "secret", name: "Jane Q Example", role: "buyer" } }, res);
    const elapsed = Date.now() - t0;
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.needsEmailConfirmation, true);
    assert.strictEqual(starts.length, 2, "both events started");
    assert.ok(Math.abs(starts[1] - starts[0]) < 150, "writes start together (parallel)");
    assert.ok(elapsed < 550, `signup took ${elapsed}ms with hanging events; one 300ms bound expected`);
  } finally {
    global.fetch = orig;
    if (saved === undefined) delete process.env.EVENTS_TRACK_TIMEOUT_MS; else process.env.EVENTS_TRACK_TIMEOUT_MS = saved;
  }
});

test("waitUntil is used only inside a Vercel request context; elsewhere track falls back to the bounded wait", async () => {
  const { loadWaitUntil } = require("../server/events");
  delete globalThis[VERCEL_CTX_SYM];
  assert.strictEqual(loadWaitUntil(), null, "package installed but no Vercel context: no waitUntil");
  await withVercelContext(async () => { assert.strictEqual(typeof loadWaitUntil(), "function"); });
});
