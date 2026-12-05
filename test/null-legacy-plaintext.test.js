// scripts/null-legacy-plaintext.js: null leftover plaintext only when pii_enc already holds the value.
// Synthetic fixtures only; Supabase is an in-memory stub. Never prints values.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
const { encryptField } = require("../server/privacy/crypto");
const { parseArgs, run } = require("../scripts/null-legacy-plaintext");

const RID = "11111111-0000-4000-8000-000000000001";
const DID = "22222222-0000-4000-8000-000000000001";
const aadR = (id) => `inspection_reports:${id}:pii`;
const aadD = (id) => `disputes:${id}:pii`;
const ADDR = "100 Example St, Testville, TX 00000";

function makeDb() {
  return {
    inspection_reports: [
      // vault already has identity; leftover plaintext can be nulled
      { id: RID, pii_enc: encryptField(JSON.stringify({ inspectorName: "Sample Inspector A", companyName: "Sample Inspections A LLC", licenseNo: "SEED-INSP-0001", propertyAddress: ADDR, buyerEmail: "buyer.test@example.test", inspectionDate: "2026-01-15" }), aadR(RID)),
        inspector_name: "Sample Inspector A", company_name: "Sample Inspections A LLC", license_no: "SEED-INSP-0001", property_address: ADDR, buyer_email: "buyer.test@example.test", seller_email: null, realtor_email: null, inspection_date: "2026-01-15", report_text_excerpt: "Synthetic excerpt that is not in the vault" },
      // plaintext NOT in the vault: must be kept
      { id: "11111111-0000-4000-8000-000000000002", pii_enc: encryptField(JSON.stringify({ inspectorName: "Sample Inspector B" }), aadR("11111111-0000-4000-8000-000000000002")),
        inspector_name: null, company_name: null, license_no: null, property_address: "200 Example St, Testville, TX 00000", buyer_email: null, seller_email: null, realtor_email: null, inspection_date: null, report_text_excerpt: null },
    ],
    disputes: [
      { id: DID, pii_enc: encryptField(JSON.stringify({ inspectorName: "Sample Inspector A", propertyAddress: ADDR, filedByEmail: "buyer.test@example.test" }), aadD(DID)),
        inspector_name: "Sample Inspector A", property_address: ADDR, filed_by_email: "buyer.test@example.test", filed_by_name: "Test Buyer" },
    ],
    calls: [],
  };
}

function install(db) {
  const reply = (j, s = 200) => ({ ok: s < 400, status: s, text: async () => JSON.stringify(j), json: async () => j });
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url); const m = opts.method || "GET"; const body = opts.body ? JSON.parse(opts.body) : undefined;
    db.calls.push({ path: u.pathname, m, body });
    const table = u.pathname.replace("/rest/v1/", "");
    const rows = db[table];
    if (!rows) return reply({ message: "missing" }, 404);
    if (m === "GET") {
      const off = Number(u.searchParams.get("offset") || 0), lim = Number(u.searchParams.get("limit") || 200);
      return reply(JSON.parse(JSON.stringify(rows.slice(off, off + lim))));
    }
    if (m === "PATCH") {
      const id = (u.searchParams.get("id") || "").replace(/^eq\./, "");
      const hit = rows.filter((r) => r.id === id);
      hit.forEach((r) => Object.assign(r, body));
      return reply(hit.map((r) => ({ id: r.id })));
    }
    return reply([], 405);
  };
}

test("dry-run (default) reports counts, changes nothing, prints no PII", async () => {
  const db = makeDb(); install(db);
  const out = [];
  const S = await run(parseArgs([]), { log: (s) => out.push(s) });
  assert.strictEqual(S.mode, "dry-run");
  assert.strictEqual(S.reports_would_null, 1);
  assert.strictEqual(S.reports_nulled, 0);
  assert.strictEqual(S.reports_columns.inspector_name, 1);
  assert.strictEqual(S.reports_columns.property_address, 1);
  assert.ok(!S.reports_columns.report_text_excerpt, "excerpt is not in pii_enc and must not be listed");
  assert.strictEqual(S.disputes_would_null, 1);
  assert.strictEqual(S.disputes_columns.inspector_name, 1);
  assert.strictEqual(S.disputes_columns.property_address, 1);
  assert.strictEqual(S.disputes_columns.filed_by_email, 1);
  assert.ok(!S.disputes_columns.filed_by_name, "filed_by_name is not in the vault, so it is kept");
  assert.strictEqual(db.inspection_reports[0].inspector_name, "Sample Inspector A");
  assert.strictEqual(db.disputes[0].inspector_name, "Sample Inspector A");
  assert.ok(!db.calls.some((c) => c.m === "PATCH"));
  assert.ok(!/example\.test|Example St|Sample Inspector|Test Buyer|SEED-/.test(out.join("")));
});

test("execute nulls only columns already present in pii_enc; keeps excerpt, unmatched address, and filed_by_name", async () => {
  const db = makeDb(); install(db);
  const S = await run(parseArgs(["--execute"]), { log() {} });
  assert.strictEqual(S.mode, "execute");
  assert.strictEqual(S.reports_nulled, 1);
  assert.strictEqual(S.disputes_nulled, 1);
  const r1 = db.inspection_reports[0], r2 = db.inspection_reports[1], d = db.disputes[0];
  for (const c of ["inspector_name", "company_name", "license_no", "property_address", "buyer_email", "inspection_date"]) {
    assert.strictEqual(r1[c], null, c);
  }
  assert.strictEqual(r1.report_text_excerpt, "Synthetic excerpt that is not in the vault");
  assert.strictEqual(r2.property_address, "200 Example St, Testville, TX 00000", "not in vault, kept");
  assert.strictEqual(d.inspector_name, null);
  assert.strictEqual(d.property_address, null);
  assert.strictEqual(d.filed_by_email, null);
  assert.strictEqual(d.filed_by_name, "Test Buyer");
  assert.strictEqual(S.failures, 0);
});

test("a mismatched vault value is not treated as already stored; an unreadable vault is skipped", async () => {
  const db = makeDb();
  db.inspection_reports[0].inspector_name = "Someone Else";
  const bad = JSON.parse(JSON.stringify(db.disputes[0].pii_enc)); bad.ct = Buffer.from("nope").toString("base64");
  db.disputes[0].pii_enc = bad;
  install(db);
  const S = await run(parseArgs(["--execute"]), { log() {} });
  assert.strictEqual(db.inspection_reports[0].inspector_name, "Someone Else");
  assert.strictEqual(db.inspection_reports[0].property_address, null, "matching columns still nulled");
  assert.strictEqual(db.disputes[0].inspector_name, "Sample Inspector A");
  assert.strictEqual(S.disputes_skipped_undecryptable, 1);
});
