// Outreach unsubscribe (CAN-SPAM). All network stubbed; synthetic example.test addresses only. Run: node --test test/outreach-unsubscribe.test.js
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.RESEND_API_KEY = "re_test";
process.env.EMAIL_FROM = "noreply@example.test";
for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) process.env[k] = crypto.randomBytes(32).toString("base64");
process.env.OUTREACH_POSTAL_ADDRESS = "1 Example Plaza, Testville, TX 00000";
delete process.env.PUBLIC_BASE_URL; delete process.env.VERCEL_URL; delete process.env.VERCEL_ENV;

const U = require("../server/unsubscribe");
const outreach = require("../api/outreach");
const unsubscribe = require("../api/unsubscribe");

const ADDR = (n) => `person${n}@example.test`;
let suppressions, sent, lookupFails, insertFails, rows, sendRows, auditRows, sendLogMissing, sendLogWriteFails;

function mkRes() {
  const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, send(b) { r.body = b; return r; }, end() { return r; } };
  return r;
}
function install() {
  suppressions = new Map(); sent = []; lookupFails = false; insertFails = false; sendRows = []; auditRows = []; sendLogMissing = false; sendLogWriteFails = false;
  global.fetch = async (url, opts = {}) => {
    const u = String(url), method = opts.method || "GET";
    const ok = (b, status = 200) => ({ ok: status < 400, status, json: async () => b, text: async () => JSON.stringify(b) });
    if (u.includes("/auth/v1/user")) return ok({ id: "u-admin", email: "admin@example.test" });
    if (u.includes("/rest/v1/profiles") && u.includes("select=role")) return ok([{ role: "admin" }]);
    if (u.includes("/rest/v1/outreach_sends")) {
      if (sendLogMissing) return ok({ message: "relation does not exist" }, 404);
      if (method === "POST") { if (!sendLogWriteFails) sendRows.push(...JSON.parse(opts.body)); return ok([], sendLogWriteFails ? 500 : 201); }
      return ok([]);
    }
    if (u.includes("/rest/v1/audit_log")) { if (method === "POST") auditRows.push(JSON.parse(opts.body)); return ok([], 201); }
    if (u.includes("/rest/v1/email_suppressions")) {
      if (method === "POST") { if (insertFails) return ok({}, 500); const b = JSON.parse(opts.body); if (!suppressions.has(b.email_bidx)) suppressions.set(b.email_bidx, b); return ok([]); }
      if (method === "PATCH") { const b = JSON.parse(opts.body); const id = u.split("email_bidx=eq.")[1].split("&")[0]; const row = suppressions.get(id); if (row && (!u.includes("source=eq.") || row.source === u.split("source=eq.")[1])) Object.assign(row, b); return ok([]); }
      if (method === "DELETE") { suppressions.delete(decodeURIComponent(u.split("email_bidx=eq.")[1])); return ok([]); }
      if (lookupFails) return ok({ message: "boom" }, 500);
      if (u.includes("email_bidx=in.(")) { const list = u.split("email_bidx=in.(")[1].replace(")", "").split(","); return ok(list.filter(b => suppressions.has(b)).map(b => ({ email_bidx: b }))); }
      if (u.includes("email_bidx=eq.")) { const b = u.split("email_bidx=eq.")[1]; return ok(suppressions.has(b) ? [{ source: suppressions.get(b).source }] : []); }
    }
    if (u.includes("api.resend.com")) { sent.push(JSON.parse(opts.body)); return ok({ id: "x" }); }
    if (u.includes("/rest/v1/profiles")) return ok([{}]);
    return ok([]);
  };
}
const ADMIN = { authorization: "Bearer admin" };
async function callOutreach(body, headers = ADMIN) { const res = mkRes(); await outreach({ method: "POST", headers, body }, res); return res; }
async function callUnsub({ method, t, body } = {}) { const res = mkRes(); await unsubscribe({ method, headers: {}, query: t === undefined ? {} : { t }, body }, res); return res; }
const urlOf = (msg) => msg.headers["List-Unsubscribe"].slice(1, -1);
const tokenOf = (url) => new URL(url).searchParams.get("t");

test("token roundtrip: carries blind index + issue time, URL-safe, no plaintext email", () => {
  const bidx = U.emailBidx("Person1@Example.test ");
  assert.strictEqual(bidx, U.emailBidx("person1@example.test"));
  const tok = U.makeToken(bidx, 1_800_000_000_000);
  assert.match(tok, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!tok.includes("example") && !Buffer.from(tok.split(".")[0], "base64url").toString("latin1").includes("example"));
  assert.deepStrictEqual(U.verifyToken(tok), { bidx, issuedAt: 1_800_000_000 });
});

test("tokens never expire (issued long ago still verifies)", () => {
  const bidx = U.emailBidx(ADDR(1));
  const old = U.makeToken(bidx, Date.UTC(2020, 0, 1));
  assert.strictEqual(U.verifyToken(old).bidx, bidx);
});

test("tampering is rejected: payload, mac, truncation, garbage, other key", () => {
  const bidx = U.emailBidx(ADDR(1)), other = U.emailBidx(ADDR(2));
  const tok = U.makeToken(bidx);
  const [p, m] = tok.split(".");
  const flip = (s) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  assert.strictEqual(U.verifyToken(flip(p) + "." + m), null);
  assert.strictEqual(U.verifyToken(p + "." + flip(m)), null);
  // swap in another recipient's payload with this recipient's mac
  assert.strictEqual(U.verifyToken(U.makeToken(other).split(".")[0] + "." + m), null);
  for (const bad of ["", "abc", p, p + ".", "." + m, tok.slice(0, -2), tok + "AA", "a.b.c", null, undefined, 42, "💥.💥"]) assert.strictEqual(U.verifyToken(bad), null);
  const saved = process.env.BLIND_INDEX_KEY_B64;
  process.env.BLIND_INDEX_KEY_B64 = crypto.randomBytes(32).toString("base64");
  assert.strictEqual(U.verifyToken(tok), null);
  process.env.BLIND_INDEX_KEY_B64 = saved;
  assert.ok(U.verifyToken(tok));
});

test("fails closed when the key is missing", () => {
  const saved = process.env.BLIND_INDEX_KEY_B64;
  delete process.env.BLIND_INDEX_KEY_B64;
  assert.throws(() => U.makeToken("a".repeat(64)));
  assert.throws(() => U.verifyToken("x".repeat(30)));
  process.env.BLIND_INDEX_KEY_B64 = saved;
});

test("GET shows the confirmation page and does NOT suppress", async () => {
  install();
  const tok = U.makeToken(U.emailBidx(ADDR(1)));
  const res = await callUnsub({ method: "GET", t: tok });
  assert.strictEqual(res.code, 200);
  assert.match(res.headers["Content-Type"], /text\/html/);
  assert.strictEqual(res.headers["Cache-Control"], "no-store");
  assert.match(res.body, /<form method="POST"/);
  assert.ok(!res.body.includes("example.test"));
  assert.strictEqual(suppressions.size, 0);
  const head = await callUnsub({ method: "HEAD", t: tok });
  assert.strictEqual(head.code, 200); assert.strictEqual(suppressions.size, 0);
});

test("POST one-click (RFC 8058) suppresses, returns 200, idempotent; stores only the blind index", async () => {
  install();
  const bidx = U.emailBidx(ADDR(1));
  const tok = U.makeToken(bidx);
  for (const body of [{ "List-Unsubscribe": "One-Click" }, "List-Unsubscribe=One-Click"]) {
    const res = await callUnsub({ method: "POST", t: tok, body });
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.headers["Cache-Control"], "no-store");
  }
  assert.strictEqual(suppressions.size, 1);
  const row = suppressions.get(bidx);
  assert.strictEqual(row.source, "one_click");
  assert.deepStrictEqual(Object.keys(row).sort(), ["email_bidx", "reason", "source"]);
  assert.ok(!JSON.stringify([...suppressions.values()]).includes("example.test"));
});

test("POST from the page button suppresses with source 'link' and shows a confirmation page", async () => {
  install();
  const res = await callUnsub({ method: "POST", t: U.makeToken(U.emailBidx(ADDR(3))), body: {} });
  assert.strictEqual(res.code, 200);
  assert.match(res.body, /unsubscribed/i);
  assert.strictEqual([...suppressions.values()][0].source, "link");
});

test("invalid tokens get a generic page and never suppress or reveal anything", async () => {
  install();
  const tok = U.makeToken(U.emailBidx(ADDR(1)));
  const bad = tok.slice(0, -3) + "AAA";
  const a = await callUnsub({ method: "GET", t: bad }), b = await callUnsub({ method: "POST", t: bad, body: { "List-Unsubscribe": "One-Click" } }), c = await callUnsub({ method: "POST" });
  for (const r of [a, b, c]) { assert.strictEqual(r.code, 400); assert.match(r.body, /isn't valid/); }
  assert.strictEqual(a.body, b.body);
  assert.strictEqual(suppressions.size, 0);
  assert.strictEqual((await callUnsub({ method: "PUT", t: tok })).code, 405);
});

test("a failed write is reported (500) without leaking details", async () => {
  install(); insertFails = true;
  const res = await callUnsub({ method: "POST", t: U.makeToken(U.emailBidx(ADDR(1))), body: { "List-Unsubscribe": "One-Click" } });
  assert.strictEqual(res.code, 500);
  assert.ok(!String(res.body).includes("500"));
});

test("unsubscribe handler logs no PII", async () => {
  install();
  const lines = []; const o = [console.log, console.error]; console.log = console.error = (s) => lines.push(String(s));
  try { await callUnsub({ method: "POST", t: U.makeToken(U.emailBidx(ADDR(1))), body: { "List-Unsubscribe": "One-Click" } }); await callUnsub({ method: "POST", t: "bad" }); }
  finally { [console.log, console.error] = o; }
  const all = lines.join("\n");
  assert.ok(!/example\.test|[0-9a-f]{64}/.test(all));
});

test("outreach skips suppressed recipients, reports a count only, sends one email each", async () => {
  install();
  suppressions.set(U.emailBidx(ADDR(2)), { source: "link" });
  const res = await callOutreach({ emails: [ADDR(1), ADDR(2), ADDR(3), ADDR(1).toUpperCase()], subject: "Hello", bodyText: "Para one.\n\nPara two." });
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(res.body, { sent: 2, failed: 0, skipped: 1, total: 3 });
  assert.deepStrictEqual(sent.map(m => m.to).sort(), [ADDR(1), ADDR(3)]);
  assert.ok(!JSON.stringify(res.body).includes("example.test"));
  assert.strictEqual(new Set(sent.map(m => m.headers["List-Unsubscribe"])).size, 2); // distinct per recipient
  // each link is tied to its own recipient
  for (const m of sent) assert.strictEqual(U.verifyToken(tokenOf(urlOf(m))).bidx, U.emailBidx(m.to));
});

test("outreach to only-suppressed recipients sends nothing", async () => {
  install();
  suppressions.set(U.emailBidx(ADDR(2)), { source: "one_click" });
  const res = await callOutreach({ emails: [ADDR(2)], subject: "s", bodyText: "b" });
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(res.body, { sent: 0, failed: 0, skipped: 1, total: 1 });
  assert.strictEqual(sent.length, 0);
});

test("outreach FAILS CLOSED when the suppression lookup errors: nothing is sent", async () => {
  install(); lookupFails = true;
  const res = await callOutreach({ emails: [ADDR(1), ADDR(2)], subject: "s", bodyText: "b" });
  assert.strictEqual(res.code, 503);
  assert.strictEqual(res.body.code, "SUPPRESSION_CHECK_FAILED");
  assert.strictEqual(sent.length, 0);
  assert.ok(!JSON.stringify(res.body).includes("example.test"));
});

test("outreach fails closed when the key is missing", async () => {
  install();
  const saved = process.env.BLIND_INDEX_KEY_B64; delete process.env.BLIND_INDEX_KEY_B64;
  try { const res = await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "b" }); assert.strictEqual(res.code, 503); assert.strictEqual(sent.length, 0); }
  finally { process.env.BLIND_INDEX_KEY_B64 = saved; }
});

test("List-Unsubscribe and List-Unsubscribe-Post headers are present and well-formed", async () => {
  install();
  await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "b" });
  const m = sent[0];
  assert.match(m.headers["List-Unsubscribe"], /^<https:\/\/www\.inspectortrust\.com\/api\/unsubscribe\?t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+>$/);
  assert.strictEqual(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.ok(!m.headers["List-Unsubscribe"].includes("example.test"));
});

test("{{UNSUBSCRIBE_URL}} is replaced in subject, html and text with the per-recipient URL", async () => {
  install();
  const res = await callOutreach({ emails: [ADDR(1), ADDR(2)], subject: "Opt out: {{UNSUBSCRIBE_URL}}", bodyText: "Hi.\n\nStop these: {{UNSUBSCRIBE_URL}}" });
  assert.strictEqual(res.body.sent, 2);
  for (const m of sent) {
    const url = urlOf(m);
    assert.ok(url.startsWith("https://www.inspectortrust.com/api/unsubscribe?t="));
    assert.strictEqual(m.subject, `Opt out: ${url}`);
    assert.ok(m.text.includes(`Stop these: ${url}`));
    assert.ok(m.html.includes(`<a href="${url}">${url}</a>`));
    for (const f of [m.subject, m.html, m.text]) assert.ok(!f.includes("{{"));
    // tag supplied -> no second appended unsubscribe footer
    assert.strictEqual(m.text.split(url).length - 1, 1);
    assert.ok(!m.html.includes("Don't want these emails?"));
  }
});

test("a template without the tag gets an unsubscribe footer plus the configured postal address", async () => {
  install();
  await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "No tag here." });
  const m = sent[0], url = urlOf(m);
  assert.ok(m.text.includes(`To unsubscribe: ${url}`));
  assert.ok(m.html.includes(`href="${url}"`));
  assert.ok(m.text.includes("1 Example Plaza") && m.html.includes("1 Example Plaza"));
  assert.ok(!m.text.includes("[POSTAL") && !m.html.includes("[POSTAL"));
});

test("BLOCKER: missing or blank OUTREACH_POSTAL_ADDRESS -> 503 POSTAL_ADDRESS_MISSING, nothing sent, no suppression lookup", async () => {
  const saved = process.env.OUTREACH_POSTAL_ADDRESS;
  for (const v of [undefined, "", "   \t\n "]) {
    install();
    let lookups = 0; const orig = global.fetch;
    global.fetch = async (url, opts) => { if (String(url).includes("email_suppressions")) lookups++; return orig(url, opts); };
    if (v === undefined) delete process.env.OUTREACH_POSTAL_ADDRESS; else process.env.OUTREACH_POSTAL_ADDRESS = v;
    try {
      const res = await callOutreach({ emails: [ADDR(1), ADDR(2)], subject: "s", bodyText: "b" });
      assert.strictEqual(res.code, 503);
      assert.strictEqual(res.body.code, "POSTAL_ADDRESS_MISSING");
      assert.strictEqual(sent.length, 0);
      assert.strictEqual(lookups, 0);
    } finally { process.env.OUTREACH_POSTAL_ADDRESS = saved; }
  }
  // a padded address is trimmed and used
  install(); process.env.OUTREACH_POSTAL_ADDRESS = "  2 Padded Rd, Testville  ";
  await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "b" });
  process.env.OUTREACH_POSTAL_ADDRESS = saved;
  assert.ok(sent[0].text.includes("\n2 Padded Rd, Testville") && !sent[0].text.includes("  2 Padded"));
});

test("end to end: the emailed link, confirmed by POST, suppresses that recipient on the next send", async () => {
  install();
  await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "b" });
  const tok = tokenOf(urlOf(sent[0]));
  assert.strictEqual((await callUnsub({ method: "GET", t: tok })).code, 200);
  assert.strictEqual(suppressions.size, 0);
  await callUnsub({ method: "POST", t: tok, body: { "List-Unsubscribe": "One-Click" } });
  sent.length = 0;
  const res = await callOutreach({ emails: [ADDR(1), ADDR(2)], subject: "s", bodyText: "b" });
  assert.deepStrictEqual(res.body, { sent: 1, failed: 0, skipped: 1, total: 2 });
});

test("admin suppress_add / suppress_remove store only the blind index; admin-only", async () => {
  install();
  let res = await callOutreach({ action: "suppress_add", email: "Person9@Example.test" });
  assert.strictEqual(res.code, 200);
  const bidx = U.emailBidx("person9@example.test");
  assert.strictEqual(suppressions.get(bidx).source, "admin");
  assert.ok(!JSON.stringify([...suppressions.values()]).includes("example.test"));
  assert.ok(!JSON.stringify(res.body).includes("example.test"));
  await callOutreach({ action: "suppress_add", email: ADDR(8), reason: "bounce" });
  assert.strictEqual(suppressions.get(U.emailBidx(ADDR(8))).source, "bounce");
  res = await callOutreach({ action: "suppress_remove", email: "person9@example.test" });
  assert.strictEqual(res.code, 200); assert.ok(!suppressions.has(bidx));
  assert.strictEqual((await callOutreach({ action: "suppress_add", email: "nope" })).code, 400);
  assert.strictEqual(sent.length, 0);
});

test("removing a recipient-initiated opt-out needs explicit confirmation", async () => {
  install();
  const bidx = U.emailBidx(ADDR(5)); suppressions.set(bidx, { source: "one_click" });
  let res = await callOutreach({ action: "suppress_remove", email: ADDR(5) });
  assert.strictEqual(res.code, 409); assert.ok(suppressions.has(bidx));
  res = await callOutreach({ action: "suppress_remove", email: ADDR(5), confirmResubscribe: true });
  assert.strictEqual(res.code, 200); assert.ok(!suppressions.has(bidx));
});

test("suppression actions still require admin (non-admin gets 403, nothing written)", async () => {
  install();
  const orig = global.fetch;
  global.fetch = async (url, opts) => { const u = String(url); if (u.includes("/rest/v1/profiles")) return { ok: true, status: 200, json: async () => [{ role: "buyer" }], text: async () => "" }; return orig(url, opts); };
  const res = await callOutreach({ action: "suppress_add", email: ADDR(1) });
  assert.strictEqual(res.code, 403); assert.strictEqual(suppressions.size, 0);
  assert.strictEqual((await callOutreach({ action: "suppress_add", email: ADDR(1) }, {})).code, 401);
});

test("migration 0011 is RLS-locked and stores no plaintext email", () => {
  const sql = require("fs").readFileSync(require("path").join(__dirname, "../db/migrations/0011_email_suppressions.sql"), "utf8");
  assert.match(sql, /email_bidx\s+text primary key/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.email_suppressions from anon, authenticated/);
  assert.ok(!/create policy/i.test(sql));
  assert.ok(!/\bemail\s+text/i.test(sql));
  assert.match(sql, /'one_click','link','admin','bounce','complaint'/);
});

test("LOW: bounce, complaint and unknown-source suppressions need confirmResubscribe; admin entries remove freely", async () => {
  for (const src of ["bounce", "complaint", "link", "something_new"]) {
    install();
    const bidx = U.emailBidx(ADDR(6)); suppressions.set(bidx, { source: src });
    let res = await callOutreach({ action: "suppress_remove", email: ADDR(6) });
    assert.strictEqual(res.code, 409, src); assert.ok(suppressions.has(bidx), src);
    if (src === "bounce" || src === "complaint") assert.strictEqual(res.body.code, "PROTECTED_SUPPRESSION");
    res = await callOutreach({ action: "suppress_remove", email: ADDR(6), confirmResubscribe: "true" });
    assert.strictEqual(res.code, 409, src); // must be boolean true
    res = await callOutreach({ action: "suppress_remove", email: ADDR(6), confirmResubscribe: true });
    assert.strictEqual(res.code, 200); assert.ok(!suppressions.has(bidx));
  }
  install();
  await callOutreach({ action: "suppress_add", email: ADDR(7) });
  assert.strictEqual((await callOutreach({ action: "suppress_remove", email: ADDR(7) })).code, 200);
  assert.strictEqual(suppressions.size, 0);
});

test("LOW: an admin entry is upgraded when the recipient later opts out, so removal then needs confirmation", async () => {
  install();
  await callOutreach({ action: "suppress_add", email: ADDR(4) });
  const bidx = U.emailBidx(ADDR(4)); assert.strictEqual(suppressions.get(bidx).source, "admin");
  await callUnsub({ method: "POST", t: U.makeToken(bidx), body: { "List-Unsubscribe": "One-Click" } });
  assert.strictEqual(suppressions.get(bidx).source, "one_click");
  assert.strictEqual((await callOutreach({ action: "suppress_remove", email: ADDR(4) })).code, 409);
  // a later bounce does not downgrade a recipient opt-out
  await callOutreach({ action: "suppress_add", email: ADDR(4), reason: "bounce" });
  assert.strictEqual(suppressions.get(bidx).source, "one_click");
});

test("LOW: plus-aliases normalize to the base address for storing, lookup and tokens", async () => {
  assert.strictEqual(U.normalizeEmail(" Person+Promo@Example.TEST "), "person@example.test");
  assert.strictEqual(U.normalizeEmail("+tag@example.test"), "+tag@example.test");
  assert.strictEqual(U.emailBidx("person1+x@example.test"), U.emailBidx("PERSON1@example.test"));
  // suppressed base -> alias skipped
  install(); suppressions.set(U.emailBidx(ADDR(1)), { source: "link" });
  let res = await callOutreach({ emails: ["person1+news@example.test", ADDR(2)], subject: "s", bodyText: "b" });
  assert.deepStrictEqual(res.body, { sent: 1, failed: 0, skipped: 1, total: 2 });
  // unsubscribed via alias link -> stored under base; base and other aliases skipped
  install();
  await callOutreach({ emails: ["person3+a@example.test"], subject: "s", bodyText: "b" });
  assert.strictEqual(sent[0].to, "person3+a@example.test"); // delivered as entered
  assert.strictEqual(U.verifyToken(tokenOf(urlOf(sent[0]))).bidx, U.emailBidx(ADDR(3)));
  await callUnsub({ method: "POST", t: tokenOf(urlOf(sent[0])), body: {} });
  assert.ok(suppressions.has(U.emailBidx(ADDR(3))));
  sent.length = 0;
  res = await callOutreach({ emails: [ADDR(3), "person3+b@example.test"], subject: "s", bodyText: "b" });
  assert.deepStrictEqual(res.body, { sent: 0, failed: 0, skipped: 2, total: 2 });
  // admin add via alias, remove via base
  await callOutreach({ action: "suppress_add", email: "person5+z@example.test" });
  assert.ok(suppressions.has(U.emailBidx(ADDR(5))));
  await callOutreach({ action: "suppress_remove", email: ADDR(5) });
  assert.ok(!suppressions.has(U.emailBidx(ADDR(5))));
});

test("LOW: unsubscribe base URL comes from PUBLIC_BASE_URL, else preview VERCEL_URL, else www", async () => {
  assert.strictEqual(U.publicBaseUrl({}), "https://www.inspectortrust.com");
  assert.strictEqual(U.publicBaseUrl({ VERCEL_URL: "x.vercel.app", VERCEL_ENV: "production" }), "https://www.inspectortrust.com");
  assert.strictEqual(U.publicBaseUrl({ VERCEL_URL: "clearinspect-abc.vercel.app", VERCEL_ENV: "preview" }), "https://clearinspect-abc.vercel.app");
  assert.strictEqual(U.publicBaseUrl({ PUBLIC_BASE_URL: "https://inspectortrust.com/", VERCEL_URL: "x.vercel.app", VERCEL_ENV: "preview" }), "https://inspectortrust.com");
  assert.strictEqual(U.publicBaseUrl({ PUBLIC_BASE_URL: "   " }), "https://www.inspectortrust.com");
  install();
  process.env.VERCEL_ENV = "preview"; process.env.VERCEL_URL = "clearinspect-abc.vercel.app";
  try {
    await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "b" });
    assert.ok(urlOf(sent[0]).startsWith("https://clearinspect-abc.vercel.app/api/unsubscribe?t="));
    assert.ok(sent[0].text.includes("https://clearinspect-abc.vercel.app/api/unsubscribe?t="));
  } finally { delete process.env.VERCEL_ENV; delete process.env.VERCEL_URL; }
});

test("LOW: key-rotation warning is documented in code, migration and docs", () => {
  const fs = require("fs"), path = require("path");
  for (const f of ["../server/unsubscribe.js", "../db/migrations/0011_email_suppressions.sql", "../docs/outreach-unsubscribe.md"])
    assert.match(fs.readFileSync(path.join(__dirname, f), "utf8"), /rotate `?BLIND_INDEX_KEY_B64/i, f);
});

const PROD = "https://www.inspectortrust.com";
test("QA2 base URL: hostile PUBLIC_BASE_URL values fall back to the prod default and log no value", () => {
  const hostile = [
    "http://www.inspectortrust.com", "https://user:pw@www.inspectortrust.com", "https://evil.example",
    'https://www.inspectortrust.com/"><script>', "https://www.inspectortrust.com/path", "https://www.inspectortrust.com/?x=1",
    "https://www.inspectortrust.com/#h", "https://www.inspectortrust.com\r\nX-Injected: 1", "https://localhost", "https://localhost:3000",
    "https://www.inspectortrust.com.evil.example", "javascript:alert(1)", "https://127.0.0.1", "//www.inspectortrust.com",
    "https://www.inspectortrust.com:8443", "https://xn--inspectortrust.example", "www.inspectortrust.com",
  ];
  const lines = []; const o = console.log; console.log = (x) => lines.push(String(x));
  try {
    for (const v of hostile) assert.strictEqual(U.publicBaseUrl({ PUBLIC_BASE_URL: v, VERCEL_ENV: "preview", VERCEL_URL: "ok-abc.vercel.app" }), PROD, JSON.stringify(v));
  } finally { console.log = o; }
  assert.ok(lines.length >= hostile.length);
  assert.ok(!lines.join("\n").includes("evil") && !lines.join("\n").includes("localhost"));
  assert.strictEqual(U.publicBaseUrl({ PUBLIC_BASE_URL: "https://inspectortrust.com/" }), "https://inspectortrust.com");
  assert.strictEqual(U.publicBaseUrl({ PUBLIC_BASE_URL: "https://WWW.inspectortrust.com" }), PROD);
});

test("QA2 base URL: VERCEL_URL is used only when VERCEL_ENV is exactly preview, and must be *.vercel.app", () => {
  assert.strictEqual(U.publicBaseUrl({ VERCEL_ENV: "preview", VERCEL_URL: "clearinspect-abc.vercel.app" }), "https://clearinspect-abc.vercel.app");
  for (const e of ["development", "production", "Preview", "", undefined]) assert.strictEqual(U.publicBaseUrl({ VERCEL_ENV: e, VERCEL_URL: "clearinspect-abc.vercel.app" }), PROD, String(e));
  for (const v of ["evil.example", "localhost", "x.vercel.app.evil.example", "a b.vercel.app", 'x".vercel.app', "x.vercel.app/path", "http://x.vercel.app", "vercel.app"])
    assert.strictEqual(U.publicBaseUrl({ VERCEL_ENV: "preview", VERCEL_URL: v }), PROD, v);
});

test("QA2 postal: invisible-only addresses are treated as missing (503, nothing sent)", async () => {
  const saved = process.env.OUTREACH_POSTAL_ADDRESS;
  const invis = ["\u200B", "\u200B\u200C\u200D\u200E\u200F", "\uFEFF", "\u00AD", "\u2060\u2061\u2062\u2063\u2064", " \u200B \t\n", "\u2066\u2069", "\u180E", "---", "... ,,"];
  try {
    for (const v of invis) {
      install(); process.env.OUTREACH_POSTAL_ADDRESS = v;
      const res = await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "b" });
      assert.strictEqual(res.code, 503, JSON.stringify(v)); assert.strictEqual(res.body.code, "POSTAL_ADDRESS_MISSING"); assert.strictEqual(sent.length, 0);
    }
    install(); process.env.OUTREACH_POSTAL_ADDRESS = "\u200B12 Oak St\uFEFF";
    assert.strictEqual((await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "b" })).code, 200);
    assert.strictEqual(sent.length, 1);
  } finally { process.env.OUTREACH_POSTAL_ADDRESS = saved; }
});

test("QA2 send log: each attempt recorded with blind index only, plus one audit row per batch with counts", async () => {
  install();
  suppressions.set(U.emailBidx(ADDR(3)), { source: "link" });
  const res = await callOutreach({ emails: [ADDR(1), "person2+x@example.test", ADDR(3)], subject: "s", bodyText: "b", campaignId: "invite-2026-12" });
  assert.strictEqual(res.body.sent, 2);
  assert.strictEqual(sendRows.length, 2);
  for (const row of sendRows) {
    assert.deepStrictEqual(Object.keys(row).sort(), ["batch_id", "campaign_id", "provider_message_id", "recipient_bidx", "sender_ref", "status"]);
    assert.match(row.recipient_bidx, /^[0-9a-f]{64}$/);
    assert.strictEqual(row.status, "sent"); assert.strictEqual(row.provider_message_id, "x"); assert.strictEqual(row.campaign_id, "invite-2026-12");
  }
  assert.ok(sendRows.some(r => r.recipient_bidx === U.emailBidx(ADDR(2))));
  assert.strictEqual(new Set(sendRows.map(r => r.batch_id)).size, 1);
  assert.ok(!JSON.stringify(sendRows).includes("example.test"));
  assert.strictEqual(auditRows.length, 1);
  const a = auditRows[0];
  assert.strictEqual(a.action, "outreach_send_batch"); assert.strictEqual(a.actor, "u-admin"); assert.strictEqual(a.target_id, sendRows[0].batch_id);
  assert.deepStrictEqual(a.meta, { sent: 2, failed: 0, skipped: 1 }); assert.strictEqual(a.item_count, 2);
  assert.ok(!JSON.stringify(a).includes("example.test"));
});

test("QA2 send log: a failed provider send is recorded as failed; unsafe campaign ids are dropped", async () => {
  install();
  const orig = global.fetch;
  global.fetch = async (url, opts) => { if (String(url).includes("api.resend.com") && JSON.parse(opts.body).to === ADDR(2)) return { ok: false, status: 500, json: async () => ({}), text: async () => "err" }; return orig(url, opts); };
  const res = await callOutreach({ emails: [ADDR(1), ADDR(2)], subject: "s", bodyText: "b", audience: "person@example.test" });
  assert.strictEqual(res.body.failed, 1);
  assert.deepStrictEqual(sendRows.map(r => r.status).sort(), ["failed", "sent"]);
  assert.ok(sendRows.every(r => r.campaign_id === null));
  assert.deepStrictEqual(auditRows[0].meta, { sent: 1, failed: 1, skipped: 0 });
});

test("QA2 send log: missing outreach_sends table fails closed (503 SEND_LOG_UNAVAILABLE), nothing sent", async () => {
  install(); sendLogMissing = true;
  const res = await callOutreach({ emails: [ADDR(1)], subject: "s", bodyText: "b" });
  assert.strictEqual(res.code, 503); assert.strictEqual(res.body.code, "SEND_LOG_UNAVAILABLE");
  assert.strictEqual(sent.length, 0); assert.strictEqual(sendRows.length, 0); assert.strictEqual(auditRows.length, 0);
});

test("QA2 migration 0012 stores only the blind index, is RLS-locked, service-role only", () => {
  const sql = require("fs").readFileSync(require("path").join(__dirname, "../db/migrations/0012_outreach_sends.sql"), "utf8");
  assert.match(sql, /recipient_bidx\s+text not null/);
  for (const c of ["campaign_id", "sender_ref", "sent_at", "provider_message_id", "status"]) assert.ok(sql.includes(c), c);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.outreach_sends from anon, authenticated/);
  assert.ok(!/create policy/i.test(sql));
  assert.ok(!/\b(email|recipient_email|address)\s+text/i.test(sql));
});
