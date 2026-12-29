// Privacy follow-up: deletion handles encrypted email_sends, undecryptable reports exit non-zero,
// rate-limit keys never store raw IPs, and recipient_email_hash is stripped from views. Fake fixtures only.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.PII_KEK_B64 = process.env.PII_KEK_B64 || crypto.randomBytes(32).toString("base64");
process.env.BLIND_INDEX_KEY_B64 = process.env.BLIND_INDEX_KEY_B64 || crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
const { encryptField } = require("../server/privacy/crypto");
const atRest = require("../server/privacy/atRest");
const { parseArgs, run, main } = require("../scripts/process-deletion-request");

const U1 = "aaaaaaaa-0000-4000-8000-000000000001";
const U2 = "aaaaaaaa-0000-4000-8000-000000000002";
const REQ = "buyer.test@example.test";
const OTHER = "other.person@example.test";
const rid = (n) => "11111111-0000-4000-8000-00000000000" + n;
const REMOVED = "removed@deleted.invalid";

function report(n, over = {}) {
  const id = rid(n);
  return { id, public_id: "rpt_fake" + n, submitted_by: U2, pii_enc: encryptField(JSON.stringify({ buyerEmail: OTHER }), "inspection_reports:" + id + ":pii"),
    buyer_email: null, seller_email: null, realtor_email: null, inspector_name: null, company_name: null, license_no: null, property_address: null,
    report_text_excerpt: null, analysis_data: { summary: "Synthetic." }, analysis_enc: null, report_photos: [], legal_hold: false, ...over };
}
function encSend(id, report_id, email) {
  const w = atRest.writeRecipientEmail(id, email, "send");
  return { id, report_id, recipient_type: "buyer", recipient_email: null, subject: null, recipient_email_enc: w.recipient_email_enc };
}
function makeDb() {
  return {
    profiles: [{ id: U1, email: REQ, name: "Test Buyer" }, { id: U2, email: OTHER, name: "Test Other" }],
    inspection_reports: [report(1), report(2, { legal_hold: true }), report(3)],
    disputes: [], report_shares: [], correction_requests: [], audit_log: [],
    email_sends: [
      { id: "e1", report_id: rid(1), recipient_type: "buyer", recipient_email: REQ, subject: null, recipient_email_enc: null }, // legacy plaintext
      encSend("e2", rid(1), REQ.toUpperCase()),                                                                             // encrypted only
      encSend("e3", rid(3), OTHER),                                                                                          // encrypted, other person
      encSend("e4", rid(2), REQ),                                                                                            // encrypted, held report
      { id: "e5", report_id: rid(3), recipient_type: "seller", recipient_email: OTHER, subject: null, recipient_email_enc: null },
    ],
    calls: [], missingSendEnc: false,
  };
}
const clone = (x) => JSON.parse(JSON.stringify(x));
function installFetch(db) {
  const reply = (j, s = 200) => ({ ok: s < 400, status: s, text: async () => (j === undefined ? "" : JSON.stringify(j)), json: async () => j });
  const matcher = (col, spec) => {
    const [op, ...rest] = spec.split("."); const val = rest.join(".");
    if (op === "eq") return (r) => String(r[col]) === val;
    if (op === "ilike") return (r) => String(r[col] ?? "").toLowerCase() === val.toLowerCase();
    throw new Error("unsupported filter " + op);
  };
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url); const method = opts.method || "GET"; const body = opts.body ? JSON.parse(opts.body) : undefined;
    db.calls.push({ path: u.pathname, method, query: u.search, body });
    const m = u.pathname.match(/^\/rest\/v1\/(\w+)$/);
    if (!m) return reply({}, 404);
    const rows = db[m[1]]; if (!rows) return reply({ message: "no table" }, 404);
    if (m[1] === "email_sends" && db.missingSendEnc && (u.searchParams.get("select") || "").includes("recipient_email_enc")) {
      return reply({ code: "42703", message: "column email_sends.recipient_email_enc does not exist" }, 400);
    }
    const filters = [...u.searchParams.entries()].filter(([k]) => !["select", "order", "limit", "offset"].includes(k)).map(([k, v]) => matcher(k, v));
    const hit = rows.filter((r) => filters.every((f) => f(r)));
    if (method === "GET") { const off = Number(u.searchParams.get("offset") || 0), lim = Number(u.searchParams.get("limit") || 1000); return reply(clone(hit.slice(off, off + lim))); }
    if (method === "PATCH") { hit.forEach((r) => Object.assign(r, body)); return reply(hit.map((r) => ({ id: r.id }))); }
    if (method === "POST") { rows.push(...(Array.isArray(body) ? body : [body])); return reply(undefined, 201); }
    return reply({}, 405);
  };
}
async function go(db, args) {
  installFetch(db);
  const out = [];
  const S = await run(parseArgs(args), { log: (s) => out.push(s) });
  return { S, out: out.join("\n") };
}
async function cli(db, args) {
  installFetch(db);
  const saved = process.exitCode; process.exitCode = 0;
  const log = console.log; console.log = () => {};
  try { await main(args); } finally { console.log = log; }
  const c = process.exitCode; process.exitCode = saved; return c;
}
const send = (db, id) => db.email_sends.find((e) => e.id === id);
const EXEC = ["--email", REQ, "--operator", "ops.bot", "--request-ref", "DSR-TEST-1", "--execute"];
const DRY = ["--email", REQ, "--operator", "ops.bot"];

test("deletion finds email_sends by plaintext and by decrypting recipient_email_enc, and clears both copies", async () => {
  const db = makeDb();
  const { S, out } = await go(db, EXEC);
  assert.ok(db.calls.some((c) => c.method === "GET" && c.path.endsWith("/email_sends") && c.query.includes("recipient_email_enc")), "SELECT includes recipient_email_enc");
  for (const id of ["e1", "e2"]) {
    assert.strictEqual(send(db, id).recipient_email, REMOVED, id + " plaintext replaced");
    assert.strictEqual(send(db, id).recipient_email_enc, null, id + " enc cleared");
  }
  assert.strictEqual(S.email_sends_scrubbed, 2);
  assert.strictEqual(S.failures, 0);
  assert.ok(!/example\.test/.test(out), "no PII in output");
});

test("deletion leaves other users' email_sends and held-report email_sends untouched", async () => {
  const db = makeDb();
  const before3 = clone(send(db, "e3")), before4 = clone(send(db, "e4")), before5 = clone(send(db, "e5"));
  await go(db, EXEC);
  assert.deepStrictEqual(send(db, "e3"), before3);
  assert.deepStrictEqual(send(db, "e4"), before4);
  assert.deepStrictEqual(send(db, "e5"), before5);
  assert.strictEqual(atRest.readRecipientEmail(send(db, "e3"), "send"), OTHER);
});

test("deletion counts an undecryptable email_sends.recipient_email_enc as a failure and leaves it alone", async () => {
  const db = makeDb();
  const bad = encSend("e6", rid(3), REQ);
  bad.recipient_email_enc = encryptField(JSON.stringify(REQ), atRest.sendEmailAad("wrong-id")); // wrong AAD
  db.email_sends.push(bad);
  const before = clone(bad);
  const { S } = await go(db, EXEC);
  assert.deepStrictEqual(send(db, "e6"), before);
  assert.ok(S.failures >= 1);
  assert.strictEqual(await cli(db, EXEC), 4, "failures exit non-zero");
});

test("deletion dry run counts encrypted email_sends but writes nothing", async () => {
  const db = makeDb(); const before = clone(db.email_sends);
  const { S } = await go(db, DRY);
  assert.strictEqual(S.email_sends_scrubbed, 2);
  assert.deepStrictEqual(db.email_sends, before);
  assert.ok(!db.calls.some((c) => c.method !== "GET"));
});

test("deletion falls back to plaintext-only email_sends when recipient_email_enc column is missing", async () => {
  const db = makeDb(); db.missingSendEnc = true;
  db.email_sends = db.email_sends.map(({ recipient_email_enc, ...r }) => r);
  const { S } = await go(db, EXEC);
  assert.strictEqual(send(db, "e1").recipient_email, REMOVED);
  assert.strictEqual(send(db, "e5").recipient_email, OTHER);
  assert.strictEqual(S.email_sends_scrubbed, 1);
  const patches = db.calls.filter((c) => c.method === "PATCH" && c.path.endsWith("/email_sends"));
  assert.ok(patches.every((c) => !("recipient_email_enc" in c.body)), "no enc column in patch when missing");
});

test("deletion CLI exits 7 when a report is skipped as undecryptable, 0 on a clean run", async () => {
  const good = makeDb();
  assert.strictEqual(await cli(good, DRY), 0);
  const db = makeDb();
  const r = db.inspection_reports[0];
  r.submitted_by = U1;
  r.pii_enc = encryptField(JSON.stringify({ buyerEmail: REQ }), "inspection_reports:" + r.id + ":pii");
  r.analysis_data_enc = encryptField(JSON.stringify({ summary: "x" }), atRest.analysisAad("99999999-0000-4000-8000-000000000009")); // wrong AAD
  const { S } = await go(db, DRY);
  assert.ok(S.reports_skipped_undecryptable >= 1);
  assert.strictEqual(S.failures, 0);
  assert.strictEqual(await cli(db, DRY), 7, "dry run");
  assert.strictEqual(await cli(db, EXEC), 7, "execute");
});

// ── rate limiting ──
const rl = require("../server/rateLimit");
const IPV4 = "198.51.100.42";
const IPV6 = "2001:db8::1";
const reqWith = (ip) => ({ headers: { "x-forwarded-for": ip } });

function capturePostgres() {
  const writes = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if ((opts.method || "GET") === "POST") writes.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => [], text: async () => "[]" };
  };
  return writes;
}

test("rate-limit keys never contain raw IPv4 or IPv6 (memory + Postgres backends)", async () => {
  const saved = process.env.RATE_LIMIT_BACKEND;
  try {
    process.env.RATE_LIMIT_BACKEND = "memory";
    rl.resetMemory();
    for (const ip of [IPV4, IPV6, "::1", "::ffff:192.0.2.1"]) {
      const k = rl.clientKey(reqWith(ip));
      const h = rl.hashIpsInKey(k);
      assert.ok(!h.includes(ip), "memory key hides " + ip);
      assert.match(h, /^ip:h[0-9a-f]{32}$/);
      await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "auth", key: k, limit: 5, windowMs: 60000 });
      await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "val_request_create_ip", key: "ip:" + ip, limit: 5, windowMs: 60000 });
    }
    process.env.RATE_LIMIT_BACKEND = "postgres";
    const writes = capturePostgres();
    for (const ip of [IPV4, IPV6, "::1", "::ffff:192.0.2.1"]) {
      await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "auth", key: rl.clientKey(reqWith(ip)), limit: 5, windowMs: 60000 });
      await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "val_request_create_ip", key: "ip:" + ip, limit: 5, windowMs: 60000 });
    }
    assert.strictEqual(writes.length, 8);
    for (const w of writes) {
      assert.ok(!/198\.51\.100\.42|2001:db8|::1|192\.0\.2\.1/.test(w.key), "stored key has no raw IP");
      assert.match(w.key, /:ip:h[0-9a-f]{32}$/);
    }
  } finally { process.env.RATE_LIMIT_BACKEND = saved; }
});

test("rate limiting still buckets the same IP together and separates different IPs", async () => {
  const saved = process.env.RATE_LIMIT_BACKEND;
  try {
    process.env.RATE_LIMIT_BACKEND = "memory";
    rl.resetMemory();
    const call = (ip) => rl.rateLimit({ SB: "", SK: "", bucket: "auth", key: rl.clientKey(reqWith(ip)), limit: 2, windowMs: 60000 });
    assert.strictEqual((await call(IPV4)).count, 1);
    assert.strictEqual((await call(IPV4)).count, 2);
    const third = await call(IPV4);
    assert.strictEqual(third.count, 3); assert.strictEqual(third.ok, false);
    assert.strictEqual((await call("198.51.100.43")).count, 1);
    assert.strictEqual((await call(IPV6)).count, 1);
    assert.strictEqual((await call("2001:DB8::1")).count, 2, "IPv6 case-insensitive");
    assert.strictEqual((await call("2001:db8::2")).count, 1);
    // user-id keys unchanged
    assert.strictEqual(rl.hashIpsInKey("user:aaaaaaaa-0000-4000-8000-000000000001"), "user:aaaaaaaa-0000-4000-8000-000000000001");
  } finally { process.env.RATE_LIMIT_BACKEND = saved; }
});

test("Postgres rate limiter fails closed for IP keys when BLIND_INDEX_KEY_B64 is missing", async () => {
  const savedB = process.env.RATE_LIMIT_BACKEND; const savedK = process.env.BLIND_INDEX_KEY_B64;
  try {
    process.env.RATE_LIMIT_BACKEND = "postgres";
    delete process.env.BLIND_INDEX_KEY_B64;
    const writes = capturePostgres();
    const r = await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "auth", key: "ip:" + IPV4, limit: 5, windowMs: 60000 });
    assert.strictEqual(r.ok, false); assert.strictEqual(r.unavailable, true);
    assert.strictEqual(writes.length, 0, "nothing written");
    // non-IP keys still work without the blind-index key
    const ok = await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "ingest", key: "user:u1", limit: 5, windowMs: 60000 });
    assert.strictEqual(ok.ok, true);
  } finally { process.env.RATE_LIMIT_BACKEND = savedB; process.env.BLIND_INDEX_KEY_B64 = savedK; }
});

for (const backend of ["memory", "postgres"]) {
  test("auth rate-limit keys hash emails, case-insensitively, and separate different emails (" + backend + ")", async () => {
    const saved = process.env.RATE_LIMIT_BACKEND;
    const savedFetch = global.fetch;
    try {
      process.env.RATE_LIMIT_BACKEND = backend;
      rl.resetMemory();
      const store = new Map();
      const queries = [];
      global.fetch = async (url, opts = {}) => {
        const u = new URL(String(url));
        queries.push(u.pathname + decodeURIComponent(u.search));
        if ((opts.method || "GET") === "POST") {
          const row = JSON.parse(opts.body);
          store.set(row.key, row);
          return { ok: true, status: 201, json: async () => [row], text: async () => JSON.stringify([row]) };
        }
        const key = (u.searchParams.get("key") || "").replace(/^eq\./, "");
        const rows = store.has(key) ? [{ count: store.get(key).count }] : [];
        return { ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) };
      };
      const call = (email) => rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "auth", key: rl.clientKey(reqWith(IPV4), email), limit: 2, windowMs: 60000 });

      const expected = "h" + crypto.createHmac("sha256", Buffer.from(process.env.BLIND_INDEX_KEY_B64, "base64"))
        .update("rate_limit_email:alice@example.com").digest("hex").slice(0, 32);
      assert.strictEqual(rl.hashIpsInKey("auth:user:  Alice@Example.com  "), "auth:user:" + expected);
      assert.strictEqual(rl.hashIpsInKey("user:alice@example.com"), "user:" + expected);
      assert.strictEqual(rl.hashIpsInKey("user:aaaaaaaa-0000-4000-8000-000000000001"), "user:aaaaaaaa-0000-4000-8000-000000000001");

      assert.strictEqual((await call("Alice@Example.com")).count, 1);
      assert.strictEqual((await call("alice@example.com")).count, 2);
      const third = await call("  ALICE@EXAMPLE.COM ");
      assert.strictEqual(third.count, 3);
      assert.strictEqual(third.ok, false);
      assert.strictEqual((await call("bob@example.com")).count, 1);

      if (backend === "postgres") {
        assert.strictEqual(store.size, 2);
        assert.strictEqual(store.get("auth:user:" + expected).count, 3);
        for (const k of store.keys()) {
          assert.match(k, /^auth:user:h[0-9a-f]{32}$/);
        }
        for (const q of queries) assert.ok(!/alice|bob|example\.com|@/i.test(q), "no raw email sent to the rate-limit table");
      }
      assert.ok(!/198\.51/.test(rl.hashIpsInKey("user:198.51.100.42@example.com")));
    } finally { process.env.RATE_LIMIT_BACKEND = saved; global.fetch = savedFetch; rl.resetMemory(); }
  });
}

test("email-keyed rate limit fails closed on Postgres without BLIND_INDEX_KEY_B64; memory falls back to SHA-256", async () => {
  const savedB = process.env.RATE_LIMIT_BACKEND; const savedK = process.env.BLIND_INDEX_KEY_B64; const savedFetch = global.fetch;
  try {
    delete process.env.BLIND_INDEX_KEY_B64;
    for (const missing of [undefined, "", "invalid"]) {
      if (missing === undefined) delete process.env.BLIND_INDEX_KEY_B64; else process.env.BLIND_INDEX_KEY_B64 = missing;
      process.env.RATE_LIMIT_BACKEND = "postgres";
      const writes = capturePostgres();
      const r = await rl.rateLimit({ SB: "http://sb.local", SK: "svc", bucket: "auth", key: rl.clientKey(reqWith(IPV4), "alice@example.com"), limit: 5, windowMs: 60000 });
      assert.strictEqual(r.ok, false); assert.strictEqual(r.unavailable, true);
      assert.strictEqual(writes.length, 0, "nothing written");
    }
    delete process.env.BLIND_INDEX_KEY_B64;
    process.env.RATE_LIMIT_BACKEND = "memory";
    rl.resetMemory();
    const expected = "user:h" + crypto.createHash("sha256").update("rate_limit_email:alice@example.com").digest("hex").slice(0, 32);
    assert.strictEqual(rl.hashIpsInKey("user: Alice@Example.com "), expected);
    const call = (email) => rl.rateLimit({ SB: "", SK: "", bucket: "auth", key: "user:" + email, limit: 5, windowMs: 60000 });
    assert.strictEqual((await call("Alice@Example.com")).count, 1);
    assert.strictEqual((await call("alice@example.com")).count, 2);
  } finally {
    if (savedB === undefined) delete process.env.RATE_LIMIT_BACKEND; else process.env.RATE_LIMIT_BACKEND = savedB;
    process.env.BLIND_INDEX_KEY_B64 = savedK;
    global.fetch = savedFetch;
    rl.resetMemory();
  }
});

// ── defense in depth ──
test("recipient_email_hash is forbidden/stripped by allowlist, authz and views", () => {
  const { LEGACY_REPORT_FORBIDDEN_KEYS, toLegacyReportView } = require("../server/privacy/allowlist");
  const { FORBIDDEN_USER_REPORT_KEYS } = require("../server/authz");
  assert.ok(LEGACY_REPORT_FORBIDDEN_KEYS.includes("recipient_email_hash"));
  assert.ok(LEGACY_REPORT_FORBIDDEN_KEYS.includes("recipient_email_enc"));
  assert.ok(FORBIDDEN_USER_REPORT_KEYS.includes("recipient_email_hash"));
  assert.ok(FORBIDDEN_USER_REPORT_KEYS.includes("recipient_email_enc"));
  const row = { ...report(1), review_status: "approved", recipient_email_hash: "deadbeef", recipient_email_enc: { ct: "x" }, token_hash: "th" };
  const v = toLegacyReportView(row, { staff: true });
  const blob = JSON.stringify(v);
  assert.ok(!blob.includes("recipient_email_hash") && !blob.includes("deadbeef"));
  assert.ok(!blob.includes("recipient_email_enc"));
  const views = require("../server/privacy/views");
  const fn = views.toReportView || views.toClientReportView;
  if (typeof fn === "function") {
    const out = JSON.stringify(fn(row, { staff: true }));
    assert.ok(!out.includes("recipient_email_hash") && !out.includes("deadbeef"));
  }
});
