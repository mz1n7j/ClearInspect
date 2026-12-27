// INS: deletion-request handling of at-rest columns added by migration 0006 (analysis_data_enc,
// report_text_excerpt_enc, report_shares.recipient_email_enc / recipient_email_hash). Fake fixtures only.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.BLIND_INDEX_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
const { encryptField, decryptField, blindIndex } = require("../server/privacy/crypto");
const atRest = require("../server/privacy/atRest");
const { parseArgs, run } = require("../scripts/process-deletion-request");

const U1 = "aaaaaaaa-0000-4000-8000-000000000001";
const U2 = "aaaaaaaa-0000-4000-8000-000000000002";
const REQ = "buyer.test@example.test";
const OTHER = "other.person@example.test";
const ADDR = "100 Example St, Testville, TX 00000";
const rid = (n) => `11111111-0000-4000-8000-00000000000${n}`;
const aadR = (id) => `inspection_reports:${id}:pii`;
const SUMMARY = `The home at ${ADDR} shows roof wear. Contact ${REQ} for access.`;
const analysis = () => ({ summary: SUMMARY, notableIssues: [{ item: "Roof", recommendation: `Ask ${REQ} about repairs` }] });
const vault = () => ({ inspectorName: "Sample Inspector A", propertyAddress: ADDR, buyerEmail: REQ, sellerEmail: OTHER });

function report(n, over = {}) {
  const id = rid(n);
  return { id, public_id: `rpt_fake${n}`, submitted_by: U2, pii_enc: encryptField(JSON.stringify(vault()), aadR(id)),
    buyer_email: null, seller_email: null, realtor_email: null, inspector_name: null, company_name: null, license_no: null, property_address: null, inspection_date: null,
    report_text_excerpt: "Synthetic excerpt", report_text_excerpt_enc: encryptField("Excerpt mentions " + REQ, atRest.excerptAad(id)),
    analysis_data: analysis(), analysis_enc: null,
    analysis_data_enc: encryptField(JSON.stringify(analysis()), atRest.analysisAad(id)),
    report_photos: [], city: "Testville", county: "Example County", metro: "Testmetro", license_hash: "h" + n, legal_hold: false, ...over };
}
function encShare(id, report_id, email, { hash = true } = {}) {
  return { id, report_id, recipient_email: null, token: null, token_hash: "th-" + id, expires_at: "2099-01-01T00:00:00Z",
    ...atRest.writeRecipientEmail(id, email, "share"), ...(hash ? {} : { recipient_email_hash: null }) };
}
function makeDb() {
  return {
    profiles: [{ id: U1, email: REQ, name: "Test Buyer" }, { id: U2, email: OTHER, name: "Test Other" }],
    inspection_reports: [
      report(1, { submitted_by: U1 }),
      report(2, { legal_hold: true }),
      report(3, { pii_enc: encryptField(JSON.stringify({ buyerEmail: OTHER }), aadR(rid(3))), analysis_data: { summary: "Unrelated." }, analysis_data_enc: encryptField(JSON.stringify({ summary: "Unrelated." }), atRest.analysisAad(rid(3))) }),
    ],
    disputes: [],
    report_shares: [
      { id: "s1", report_id: rid(1), recipient_email: REQ, token: "tok-1", expires_at: "2099-01-01T00:00:00Z" },        // legacy plaintext
      encShare("s4", rid(1), REQ.toUpperCase()),                                                                        // encrypted + hash
      encShare("s5", rid(3), REQ, { hash: false }),                                                                     // encrypted, no hash (fallback decrypt)
      encShare("s6", rid(3), OTHER),                                                                                    // encrypted, other person
      encShare("s7", rid(2), REQ),                                                                                      // encrypted, held report
      encShare("s8", rid(3), REQ, { hash: false }),                                                                     // fallback, requester
    ],
    email_sends: [], correction_requests: [], audit_log: [], deleted: [], calls: [],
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
    const filters = [...u.searchParams.entries()].filter(([k]) => !["select", "order", "limit", "offset"].includes(k)).map(([k, v]) => matcher(k, v));
    const hit = rows.filter((r) => filters.every((f) => f(r)));
    if (method === "GET") { const off = Number(u.searchParams.get("offset") || 0), lim = Number(u.searchParams.get("limit") || 1000); return reply(clone(hit.slice(off, off + lim))); }
    if (method === "PATCH") { hit.forEach((r) => Object.assign(r, body)); return reply(hit.map((r) => ({ id: r.id }))); }
    return reply({}, 405);
  };
}
async function go(db, args) {
  installFetch(db);
  const out = [];
  const S = await run(parseArgs(args), { log: (s) => out.push(s) });
  return { S, out: out.join("\n") };
}
const byId = (db, id) => db.report_shares.find((s) => s.id === id);
const EXEC = ["--email", REQ, "--operator", "ops.bot", "--request-ref", "DSR-TEST-1", "--execute"];

test("deletion selects analysis_data_enc, re-redacts and re-encrypts it; hydrateReportSecrets never resurfaces deleted PII", async () => {
  const db = makeDb();
  const { S } = await go(db, EXEC);
  assert.ok(db.calls.some((c) => c.method === "GET" && c.path.endsWith("/inspection_reports") && c.query.includes("analysis_data_enc")), "SELECT includes analysis_data_enc");
  const r1 = db.inspection_reports[0];
  assert.ok(r1.analysis_data_enc, "encrypted copy kept");
  const stored = JSON.parse(decryptField(r1.analysis_data_enc, atRest.analysisAad(r1.id)));
  assert.ok(!JSON.stringify(stored).includes(REQ), "deleted email gone from analysis_data_enc");
  assert.ok(!JSON.stringify(stored).includes("100 Example St"), "deleted address gone from analysis_data_enc");
  const hydrated = atRest.hydrateReportSecrets({ ...r1 });
  const blob = JSON.stringify(hydrated);
  assert.ok(!blob.includes(REQ) && !blob.includes("100 Example St"), "hydrated view has no deleted PII");
  assert.ok(!("analysis_data_enc" in hydrated));
  assert.ok(hydrated.analysis_data && typeof hydrated.analysis_data === "object");
  // unrelated report untouched
  const r3 = db.inspection_reports[2];
  assert.deepStrictEqual(JSON.parse(decryptField(r3.analysis_data_enc, atRest.analysisAad(r3.id))), { summary: "Unrelated." });
  // held report untouched
  const r2 = db.inspection_reports[1];
  assert.ok(JSON.stringify(JSON.parse(decryptField(r2.analysis_data_enc, atRest.analysisAad(r2.id)))).includes(REQ));
  assert.strictEqual(S.failures, 0);
});

test("deletion fails closed when analysis_data_enc cannot be decrypted: report is skipped, nothing written to it", async () => {
  const db = makeDb();
  const r1 = db.inspection_reports[0];
  r1.analysis_data_enc = encryptField(JSON.stringify(analysis()), atRest.analysisAad("99999999-0000-4000-8000-000000000009")); // wrong AAD
  const before = clone(r1);
  const { S } = await go(db, EXEC);
  assert.deepStrictEqual(db.inspection_reports[0], before, "unreadable encrypted analysis: row untouched");
  assert.ok(S.reports_skipped_undecryptable >= 1);
});

test("deletion nulls report_text_excerpt_enc together with report_text_excerpt", async () => {
  const db = makeDb();
  await go(db, EXEC);
  const r1 = db.inspection_reports[0];
  assert.strictEqual(r1.report_text_excerpt, null);
  assert.strictEqual(r1.report_text_excerpt_enc, null);
  assert.strictEqual(db.inspection_reports[1].report_text_excerpt_enc !== null, true, "held report keeps its excerpt");
});

test("deletion finds and closes shares addressed to the requester via plaintext, recipient_email_hash, and fallback decrypt", async () => {
  const db = makeDb();
  const { S, out } = await go(db, EXEC);
  for (const id of ["s1", "s4", "s5", "s8"]) {
    const s = byId(db, id);
    assert.strictEqual(s.recipient_email, "removed@deleted.invalid", id + " closed");
    assert.ok(Date.parse(s.expires_at) <= Date.now() + 1000, id + " expired");
    if ("recipient_email_enc" in s) assert.strictEqual(s.recipient_email_enc, null, id + " enc cleared");
    if ("recipient_email_hash" in s) assert.strictEqual(s.recipient_email_hash, null, id + " hash cleared");
  }
  const s6 = byId(db, "s6");
  assert.strictEqual(s6.recipient_email, null); assert.ok(s6.recipient_email_enc, "other person's encrypted share untouched");
  assert.strictEqual(atRest.readRecipientEmail(s6, "share"), OTHER);
  const s7 = byId(db, "s7");
  assert.ok(s7.recipient_email_enc, "share of a held report untouched");
  assert.strictEqual(S.shares_closed, 4);
  assert.ok(!/example\.test/.test(out), "no PII in output");
});

test("deletion dry run counts encrypted shares but writes nothing", async () => {
  const db = makeDb(); const before = clone(db.report_shares);
  const { S } = await go(db, ["--email", REQ, "--operator", "ops.bot"]);
  assert.strictEqual(S.shares_closed, 4);
  assert.deepStrictEqual(db.report_shares, before);
});

test("new shares carry recipient_email_hash = blindIndex(lowercase email)", () => {
  const w = atRest.writeRecipientEmail("sid-1", "Invited@Example.test", "share");
  assert.strictEqual(w.recipient_email_hash, blindIndex("invited@example.test"));
  assert.strictEqual(w.recipient_email, null);
  assert.ok(w.recipient_email_enc);
});

test("migration 0006: apply-before-deploy note, hash column + index, token nullable, RLS on limiter tables", () => {
  const sql = require("fs").readFileSync(require.resolve("../db/migrations/0006_at_rest_and_rate_limits.sql"), "utf8");
  assert.match(sql, /MUST be applied to production BEFORE deploying this branch/);
  assert.match(sql, /add column if not exists recipient_email_hash text/);
  assert.match(sql, /create index if not exists report_shares_recipient_email_hash_idx/);
  assert.match(sql, /alter table public\.report_shares alter column token drop not null;/);
  for (const t of ["api_rate_limits", "ai_spend_daily"]) {
    assert.match(sql, new RegExp("alter table public\\." + t + " enable row level security;"));
    assert.match(sql, new RegExp("revoke all on public\\." + t + " from anon, authenticated"));
  }
});
