// scripts/process-deletion-request.js: staff-run consumer deletion request. Fake fixtures only
// (@example.test, "Example St", SEED- licenses); the Supabase REST + storage API is an in-memory stub.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64"); // random per run; never a real key
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
const { encryptField, decryptField } = require("../server/privacy/crypto");
const { parseArgs, run, CliError } = require("../scripts/process-deletion-request");

const U1 = "aaaaaaaa-0000-4000-8000-000000000001";
const U2 = "aaaaaaaa-0000-4000-8000-000000000002";
const REQ = "buyer.test@example.test";
const OTHER = "other.person@example.test";
const ADDR = "100 Example St, Testville, TX 00000";
const rid = (n) => `11111111-0000-4000-8000-00000000000${n}`;
const did = (n) => `22222222-0000-4000-8000-00000000000${n}`;
const aadR = (id) => `inspection_reports:${id}:pii`;
const aadA = (id) => `inspection_reports:${id}:analysis`;
const aadD = (id) => `disputes:${id}:pii`;
const SUMMARY = `The home at ${ADDR} shows roof wear. Contact ${REQ} for access. Sample Inspector A recommends a roofer.`;
const analysis = () => ({ summary: SUMMARY, trustScore: 77, notableIssues: [{ item: "Roof", recommendation: `Ask ${REQ} about repairs` }] });

function vault(extra = {}) {
  return { inspectorName: "Sample Inspector A", companyName: "Sample Inspections A LLC", licenseNo: "SEED-INSP-0001", propertyAddress: ADDR, buyerEmail: REQ, sellerEmail: "seller.test@example.test", realtorEmail: "", inspectionDate: "2026-01-15", ...extra };
}
function report(n, over = {}) {
  const id = rid(n);
  return { id, public_id: `rpt_fake${n}`, submitted_by: U2, pii_enc: encryptField(JSON.stringify(vault()), aadR(id)),
    buyer_email: null, seller_email: null, realtor_email: null, inspector_name: null, company_name: null, license_no: null, property_address: null, inspection_date: null,
    report_text_excerpt: "Synthetic excerpt", analysis_data: analysis(), analysis_enc: encryptField(JSON.stringify(analysis()), aadA(id)),
    report_photos: [{ path: `${U2}/p${n}.jpg` }], city: "Testville", county: "Example County", metro: "Testmetro", license_hash: "hash" + n, legal_hold: false, ...over };
}
function makeDb() {
  return {
    profiles: [{ id: U1, email: REQ, name: "Test Buyer" }, { id: U2, email: OTHER, name: "Test Other" }],
    inspection_reports: [
      report(1, { submitted_by: U1 }),                                   // requester's own report (submitter + buyer)
      report(2, { legal_hold: true }),                                   // buyer == requester but LEGAL HOLD
      report(3, { pii_enc: encryptField(JSON.stringify(vault({ buyerEmail: OTHER, propertyAddress: "200 Example St" })), aadR(rid(3))) }), // unrelated
      report(4, { pii_enc: null, buyer_email: REQ, property_address: ADDR, inspector_name: "Sample Inspector B" }), // legacy plaintext
    ],
    disputes: [
      { id: did(1), report_id: rid(1), filed_by: U1, filed_by_email: null, filed_by_name: null, inspector_name: null, property_address: null, reason: `Please review ${ADDR}`, resolution_note: `Contacted ${REQ}`, pii_enc: encryptField(JSON.stringify({ filedByEmail: REQ, filedByName: "Test Buyer", inspectorName: "Sample Inspector A", propertyAddress: ADDR }), aadD(did(1))), legal_hold: false },
      { id: did(2), report_id: rid(2), filed_by: U1, filed_by_email: REQ, filed_by_name: "Test Buyer", inspector_name: null, property_address: ADDR, reason: "x", resolution_note: null, pii_enc: null, legal_hold: false }, // report on hold
      { id: did(3), report_id: rid(3), filed_by: U1, filed_by_email: REQ, filed_by_name: "Test Buyer", inspector_name: null, property_address: null, reason: "held dispute", resolution_note: null, pii_enc: null, legal_hold: true },
      { id: did(4), report_id: rid(3), filed_by: U2, filed_by_email: OTHER, filed_by_name: "Test Other", inspector_name: null, property_address: null, reason: "unrelated", resolution_note: null, pii_enc: null, legal_hold: false },
    ],
    report_shares: [{ id: "s1", report_id: rid(1), recipient_email: REQ, token: "tok-1", expires_at: "2099-01-01T00:00:00Z" }, { id: "s2", report_id: rid(2), recipient_email: REQ, token: "tok-2", expires_at: "2099-01-01T00:00:00Z" }, { id: "s3", report_id: rid(3), recipient_email: OTHER, token: "tok-3", expires_at: "2099-01-01T00:00:00Z" }],
    email_sends: [{ id: "e1", report_id: rid(1), recipient_email: REQ.toUpperCase(), subject: `Report for ${ADDR}` }, { id: "e2", report_id: rid(3), recipient_email: OTHER, subject: "other" }],
    correction_requests: [{ id: "c1", report_id: rid(1), submitter_email: REQ, reason: `Please fix, reply to ${REQ}` }],
    audit_log: [], deleted: [], calls: [], noLegalHold: false, failDeleteObjects: false,
  };
}
const clone = (x) => JSON.parse(JSON.stringify(x));

function installFetch(db) {
  const reply = (j, s = 200) => ({ ok: s < 400, status: s, text: async () => (j === undefined ? "" : JSON.stringify(j)), json: async () => j });
  const matcher = (col, spec) => {
    const [op, ...rest] = spec.split("."); const val = rest.join(".");
    if (op === "eq") return (r) => String(r[col]) === val;
    if (op === "ilike") { const rx = new RegExp("^" + val.replace(/\\(.)/g, "\u0000$1").replace(/[.+^${}()|[\]]/g, "\\$&").replace(/\*/g, ".*").replace(/\u0000(.)/g, (_, c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) + "$", "i"); return (r) => rx.test(String(r[col] ?? "")); }
    throw new Error("unsupported filter " + op);
  };
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url); const method = opts.method || "GET"; const body = opts.body ? JSON.parse(opts.body) : undefined;
    db.calls.push({ path: u.pathname, method, body });
    if (u.pathname.startsWith("/storage/v1/object/") && method === "DELETE") {
      if (db.failDeleteObjects) return reply({}, 500);
      db.deleted.push(...body.prefixes); return reply(body.prefixes.map((name) => ({ name })));
    }
    const m = u.pathname.match(/^\/rest\/v1\/(\w+)$/);
    if (!m) return reply({}, 404);
    const table = m[1];
    if (table === "audit_log" && method === "POST") { db.audit_log.push(body); return reply(undefined, 201); }
    const rows = db[table]; if (!rows) return reply({ message: "no table" }, 404);
    if (db.noArchiveCol && (u.searchParams.get("select") || "").includes("analysis_archive_enc")) return reply({ code: "42703", message: "column inspection_reports.analysis_archive_enc does not exist" }, 400);
    if ((u.searchParams.get("select") || "").includes("legal_hold") && db.noLegalHold) return reply({ code: "42703", message: "column inspection_reports.legal_hold does not exist" }, 400);
    const filters = [...u.searchParams.entries()].filter(([k]) => !["select", "order", "limit", "offset"].includes(k)).map(([k, v]) => matcher(k, v));
    const hit = rows.filter((r) => filters.every((f) => f(r)));
    if (method === "GET") {
      const off = Number(u.searchParams.get("offset") || 0), lim = Number(u.searchParams.get("limit") || 1000);
      return reply(clone(hit.slice(off, off + lim)));
    }
    if (method === "PATCH") { hit.forEach((r) => Object.assign(r, body)); return reply(hit.map((r) => ({ id: r.id }))); }
    return reply({}, 405);
  };
}
async function go(db, args, over = {}) {
  installFetch(db);
  const out = []; const opts = parseArgs(args);
  const S = await run(opts, { log: (s) => out.push(s), ...over });
  return { S, out: out.join("\n") };
}
const vaultOf = (r) => JSON.parse(decryptField(r.pii_enc, aadR(r.id)));

test("args: requester required, execute needs a ticket code, scope/ids validated", () => {
  assert.throws(() => parseArgs([]), (e) => e instanceof CliError && e.code === "REQUESTER_REQUIRED");
  assert.throws(() => parseArgs(["--email", REQ, "--execute", "--operator", "ops.bot"]), (e) => e.code === "REQUEST_REF_REQUIRED_FOR_EXECUTE");
  assert.throws(() => parseArgs(["--email", "not-an-email", "--operator", "ops.bot"]), (e) => e.code === "INVALID_EMAIL");
  assert.throws(() => parseArgs(["--user-id", "nope", "--operator", "ops.bot"]), (e) => e.code === "INVALID_USER_ID");
  assert.throws(() => parseArgs(["--email", REQ, "--scope", "everything", "--operator", "ops.bot"]), (e) => e.code === "INVALID_SCOPE");
  assert.throws(() => parseArgs(["--email", REQ, "--request-ref", "has spaces!", "--operator", "ops.bot"]), (e) => e.code === "INVALID_REQUEST_REF");
  const o = parseArgs(["--email", REQ.toUpperCase(), "--operator", "ops.bot"]);
  assert.strictEqual(o.execute, false, "dry-run is the default");
  assert.strictEqual(o.email, REQ);
});

test("dry run (default): reports counts only, changes nothing, writes no audit rows", async () => {
  const db = makeDb(); const before = clone(db);
  const { S, out } = await go(db, ["--email", REQ, "--operator", "ops.bot"]);
  assert.strictEqual(S.mode, "dry-run");
  assert.strictEqual(S.reports_matched, 3);              // 1, 2 (held), 4
  assert.strictEqual(S.reports_skipped_legal_hold, 1);
  assert.strictEqual(S.reports_deidentified, 2);         // "would" counts in dry-run
  assert.deepStrictEqual({ ...db, calls: [] }, { ...before, calls: [] }, "no data changed");
  assert.ok(!db.calls.some((c) => c.method !== "GET"), "dry-run issues no writes");
  assert.strictEqual(db.audit_log.length, 0);
  assert.ok(!/example\.test|Example St|Sample Inspector|Test Buyer|aaaaaaaa|SEED-/.test(out), "output contains counts only, no PII");
});

test("execute: de-identifies the requester in reports, keeps findings, skips legal holds, audits without PII", async () => {
  const db = makeDb(); const held = clone(db.inspection_reports[1]); const unrelated = clone(db.inspection_reports[2]);
  const { S, out } = await go(db, ["--email", REQ, "--request-ref", "DSR-2026-0007", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.failures, 0); assert.strictEqual(S.audit_failures, 0);
  const [r1, r2, r3, r4] = db.inspection_reports;
  // r1: requester-side data gone from the vault; inspector identity + other party kept
  const v1 = vaultOf(r1);
  assert.deepStrictEqual(Object.keys(v1).sort(), ["companyName", "inspectorName", "licenseNo", "realtorEmail", "sellerEmail"].sort());
  assert.ok(!("buyerEmail" in v1) && !("propertyAddress" in v1) && !("inspectionDate" in v1));
  assert.strictEqual(v1.inspectorName, "Sample Inspector A");
  assert.strictEqual(r1.report_text_excerpt, null);
  assert.deepStrictEqual([r1.city, r1.county, r1.metro], [null, null, null]);
  // findings kept, requester's email + address scrubbed from the redacted text, in both copies
  assert.strictEqual(r1.analysis_data.trustScore, 77);
  const flat = JSON.stringify(r1.analysis_data) + decryptField(r1.analysis_enc, aadA(r1.id));
  assert.ok(!flat.includes(REQ) && !flat.includes("Example St") && !flat.includes("buyer.test"), "no requester data left in findings");
  assert.ok(JSON.parse(decryptField(r1.analysis_enc, aadA(r1.id))).trustScore === 77);
  // legacy-plaintext report (r4) nulled
  for (const c of ["buyer_email", "property_address", "report_text_excerpt"]) assert.strictEqual(r4[c], null, c);
  assert.strictEqual(r4.inspector_name, "Sample Inspector B", "inspector identity is not the requester's");
  // legal hold + unrelated reports are byte-for-byte untouched
  assert.deepStrictEqual(r2, held);
  assert.deepStrictEqual(r3, unrelated);
  assert.strictEqual(S.reports_skipped_legal_hold, 1);
  // disputes: filer data removed from d1; d2 (report on hold) and d3 (dispute hold) skipped; d4 unrelated
  const [d1, d2, d3, d4] = db.disputes;
  assert.strictEqual(d1.filed_by_name, null);
  const dv = JSON.parse(decryptField(d1.pii_enc, aadD(d1.id)));
  assert.deepStrictEqual(dv, { inspectorName: "Sample Inspector A" });
  assert.ok(!JSON.stringify([d1.reason, d1.resolution_note]).match(/Example St|buyer\.test/));
  assert.strictEqual(d2.filed_by_email, REQ); assert.strictEqual(d3.filed_by_email, REQ); assert.strictEqual(d4.filed_by_email, OTHER);
  assert.strictEqual(S.disputes_deidentified, 1); assert.strictEqual(S.disputes_skipped_legal_hold, 2);
  // shares / email log / correction requests addressed to the requester (not the held report's)
  const [s1, s2, s3] = db.report_shares;
  assert.strictEqual(s1.recipient_email, "removed@deleted.invalid"); assert.ok(Date.parse(s1.expires_at) <= Date.now() + 1000);
  assert.strictEqual(s2.recipient_email, REQ, "share of a held report untouched"); assert.strictEqual(s3.recipient_email, OTHER);
  assert.strictEqual(db.email_sends[0].recipient_email, "removed@deleted.invalid"); assert.strictEqual(db.email_sends[1].recipient_email, OTHER);
  assert.ok(!db.correction_requests[0].reason.includes(REQ) && db.correction_requests[0].submitter_email === "removed@deleted.invalid");
  // audit: no PII, ticket code recorded, summary row last
  assert.ok(db.audit_log.length >= 5);
  const blob = JSON.stringify(db.audit_log);
  assert.ok(!/example\.test|Example St|Sample Inspector|Test Buyer|SEED-|aaaaaaaa/.test(blob), "audit log must not contain PII or the requester's id");
  assert.ok(db.audit_log.every((a) => a.meta.reason_code === "DSR-2026-0007" && a.meta.kind === "consumer_deletion_request" && "item_count" in a && a.at));
  assert.strictEqual(db.audit_log[db.audit_log.length - 1].action, "deletion_request_executed");
  assert.ok(!db.audit_log.some((a) => a.target_id === rid(2) || a.target_id === "rpt_fake2"), "held report never appears as changed");
  assert.ok(!/example\.test|Example St|Sample Inspector|Test Buyer/.test(out));
  // every write to a report/dispute is guarded by legal_hold=false at the database level too
  assert.ok(db.calls.filter((c) => c.method === "PATCH" && /inspection_reports|disputes/.test(c.path)).length >= 3);
});

test("a requester id with no profile email still matches records they submitted; user-id works", async () => {
  const db = makeDb();
  const { S } = await go(db, ["--user-id", U1, "--request-ref", "DSR-1", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.requester_profile_found, true);
  assert.ok(S.reports_deidentified >= 2 && S.failures === 0);
  assert.ok(!("buyerEmail" in vaultOf(db.inspection_reports[0])));
});

test("all-identity scope clears the whole vault and the license blind index", async () => {
  const db = makeDb();
  await go(db, ["--email", REQ, "--scope", "all-identity", "--request-ref", "DSR-2", "--execute", "--operator", "ops.bot"]);
  const r1 = db.inspection_reports[0];
  assert.strictEqual(r1.pii_enc, null); assert.strictEqual(r1.license_hash, null);
  assert.ok(!JSON.stringify(r1.analysis_data).includes("Sample Inspector A"), "inspector name also scrubbed from findings");
  assert.strictEqual(r1.analysis_data.trustScore, 77);
  assert.strictEqual(db.inspection_reports[3].inspector_name, null);
});

test("refuses to run (and changes nothing) when the legal_hold column does not exist", async () => {
  const db = makeDb(); db.noLegalHold = true; installFetch(db);
  await assert.rejects(() => run(parseArgs(["--email", REQ, "--request-ref", "DSR-3", "--execute", "--operator", "ops.bot"]), { log() {} }), (e) => e instanceof CliError && /LEGAL_HOLD_COLUMN_MISSING/.test(e.code) && e.exit === 2);
  assert.ok(!db.calls.some((c) => c.method !== "GET"));
  assert.strictEqual(db.audit_log.length, 0);
});

test("an unreadable (tampered) vault is skipped, not overwritten", async () => {
  const db = makeDb();
  const bad = clone(db.inspection_reports[0].pii_enc); bad.ct = Buffer.from("garbage").toString("base64");
  db.inspection_reports[0].pii_enc = bad; const before = clone(db.inspection_reports[0]);
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-4", "--execute", "--operator", "ops.bot"]);
  assert.deepStrictEqual(db.inspection_reports[0], before);
  assert.ok(S.reports_skipped_undecryptable >= 1 && S.vaults_unreadable >= 1);
});

test("--delete-photos removes the storage objects of de-identified reports only; default keeps them", async () => {
  let db = makeDb();
  await go(db, ["--email", REQ, "--request-ref", "DSR-5", "--execute", "--operator", "ops.bot"]);
  assert.deepStrictEqual(db.deleted, []); assert.strictEqual(db.inspection_reports[0].report_photos.length, 1);
  db = makeDb();
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-6", "--execute", "--delete-photos", "--operator", "ops.bot"]);
  assert.deepStrictEqual(db.deleted.sort(), [`${U2}/p1.jpg`, `${U2}/p4.jpg`]);
  assert.strictEqual(S.photo_objects_deleted, 2);
  assert.deepStrictEqual(db.inspection_reports[0].report_photos, []);
  assert.strictEqual(db.inspection_reports[1].report_photos.length, 1, "held report photos are kept");
});

test("a failed photo delete leaves that report untouched and is reported as a failure", async () => {
  const db = makeDb(); db.failDeleteObjects = true; const before = clone(db.inspection_reports[0]);
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-7", "--execute", "--delete-photos", "--operator", "ops.bot"]);
  assert.deepStrictEqual(db.inspection_reports[0], before);
  assert.ok(S.failures >= 1);
});

test("the script is not an HTTP endpoint and writes no backup of removed values", () => {
  const fs = require("fs"), path = require("path");
  assert.ok(!fs.existsSync(path.join(__dirname, "../api/process-deletion-request.js")));
  const src = fs.readFileSync(path.join(__dirname, "../scripts/process-deletion-request.js"), "utf8");
  assert.ok(!/writeFileSync|appendFileSync|console\.log/.test(src), "no files written, no console.log of values");
});

test("S4b: re-redaction removes character-spaced and obfuscated forms of the requester's email", async () => {
  const db = makeDb();
  const spaced = "b u y e r . t e s t @ e x a m p l e . t e s t";
  const atDot = "buyer.test at example dot test";
  const dotted = "b.u.y.e.r.t.e.s.t.@.e.x.a.m.p.l.e.t.e.s.t";
  db.inspection_reports[0].analysis_data = {
    summary: `Contact ${spaced} or ${atDot}. Also ${dotted}. Trust stays 77.`,
    trustScore: 77,
  };
  db.inspection_reports[0].analysis_enc = encryptField(JSON.stringify(db.inspection_reports[0].analysis_data), aadA(rid(1)));
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-S4B", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.failures, 0);
  const flat = JSON.stringify(db.inspection_reports[0].analysis_data);
  assert.ok(!/buyer\.test|example\.test|b u y e r|at example dot/i.test(flat), flat);
  assert.strictEqual(db.inspection_reports[0].analysis_data.trustScore, 77);
});

test("S4b: --email and --user-id must name the same account; a mismatch refuses and writes nothing", async () => {
  const db = makeDb(); const before = clone(db.inspection_reports[0]);
  installFetch(db);
  await assert.rejects(
    () => run(parseArgs(["--email", REQ, "--user-id", U2, "--request-ref", "DSR-MM", "--execute", "--operator", "ops.bot"]), { log() {} }),
    (e) => e instanceof CliError && e.code === "REQUESTER_MISMATCH" && e.exit === 2
  );
  assert.deepStrictEqual(db.inspection_reports[0], before);
  assert.ok(!db.calls.some((c) => c.method === "PATCH"));
  assert.strictEqual(db.audit_log.length, 0);

  // Matching pair still works.
  const { S } = await go(db, ["--email", REQ, "--user-id", U1, "--request-ref", "DSR-OK", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.requester_profile_found, true);
  assert.ok(S.reports_deidentified >= 1);
});

test("S4b lows: fullwidth, zero-width, %40 / =40 / entity-encoded and soft-wrapped forms of the requester's email are redacted; unrelated text and scores survive", async () => {
  const { scrubKnown, foldText } = require("../server/privacy/redact");
  const FW = (s) => s.replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).replace(/@/g, "\uff20").replace(/\./g, "\uff0e");
  const cases = {
    fullwidth: FW("buyer.test@example.test"),
    fullwidthAt: "buyer.test\uff20example.test",
    zeroWidth: "b\u200buyer.t\u200be\u2060st@exa\ufeffmple.te\u00adst",
    percent: "buyer.test%40example.test",
    qp: "buyer.test=40example.test",
    qpDot: "buyer=2Etest=40example=2Etest",
    entity: "buyer.test&#64;example.test",
    softWrap: "buyer.test=\n@example.test",
    mixed: "B\u200bU Y E R\uff0eTEST (at) example [dot] test",
    ideographicDot: "buyer\u3002test@example\u3002test",
  };
  for (const [name, form] of Object.entries(cases)) {
    const out = scrubKnown(`Contact ${form} today. Score 77.`, [REQ]);
    assert.ok(!/buyer|example|test@/i.test(out.replace(/\[REDACTED\]/g, "")), `${name}: ${out}`);
    assert.match(out, /Contact \[REDACTED\] today\. Score 77\./, name);
  }
  assert.strictEqual(scrubKnown("buyers and examples are not an email: tests@host", [REQ]).includes("[REDACTED]"), false, "partial words are not redacted");
  assert.strictEqual(foldText("a\u200b b").text, "a b");
  // End to end through the script: stored analysis is rewritten without any of those forms and keeps its score.
  const db = makeDb();
  db.inspection_reports[0].analysis_data = { summary: Object.values(cases).join(" | "), trustScore: 77 };
  db.inspection_reports[0].analysis_enc = encryptField(JSON.stringify(db.inspection_reports[0].analysis_data), aadA(rid(1)));
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-S4B2", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.failures, 0);
  const flat = JSON.stringify(db.inspection_reports[0].analysis_data);
  assert.ok(!/buyer|example|\u200b|%40|=40|&#64;/i.test(flat), flat);
  assert.strictEqual(db.inspection_reports[0].analysis_data.trustScore, 77);
});

// ── analysis_archive_enc (migration 0013): same treatment as analysis_enc ────────────────────────────────────────
const aadArc = (id) => "inspection_reports:" + id + ":analysis_archive";
const archiveOf = (extra = "") => ({ v: 1, kind: "legacy_analysis_archive", analysis_data: analysis(), report_text_excerpt: "Raw: " + ADDR + " " + REQ + extra });
const withArchive = (db, i) => { const r = db.inspection_reports[i]; r.analysis_archive_enc = encryptField(JSON.stringify(archiveOf()), aadArc(r.id)); return r; };

test("archive: the legacy raw-data archive is re-redacted with the removed values (and stays readable under its own AAD)", async () => {
  const db = makeDb(); const r1 = withArchive(db, 0); const enc0 = r1.analysis_enc;
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-2026-0009", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.failures, 0);
  assert.notStrictEqual(r1.analysis_enc, enc0, "analysis_enc is still handled as before");
  const a = JSON.parse(decryptField(r1.analysis_archive_enc, aadArc(r1.id)));
  assert.strictEqual(a.kind, "legacy_analysis_archive"); assert.strictEqual(a.analysis_data.trustScore, 77);
  const flat = JSON.stringify(a);
  assert.ok(!flat.includes(REQ) && !flat.includes("Example St") && !flat.includes("buyer.test"), "no requester data left in the archive");
  assert.throws(() => decryptField(r1.analysis_archive_enc, aadA(r1.id)), "archive AAD differs from analysis_enc AAD");
});

test("archive: an unreadable archive makes the report be skipped untouched (fail closed); a legal-hold report's archive is never touched", async () => {
  const db = makeDb(); const r1 = withArchive(db, 0); const r2 = withArchive(db, 1);
  r1.analysis_archive_enc = encryptField(JSON.stringify(archiveOf()), aadArc("99999999-0000-4000-8000-000000000009")); // wrong AAD
  const before1 = clone(r1), before2 = clone(r2);
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-2026-0010", "--execute", "--operator", "ops.bot"]);
  assert.ok(S.reports_skipped_unreadable_archive >= 1); assert.strictEqual(S.reports_skipped_undecryptable, 0, "unreadable archive not double-counted"); assert.deepStrictEqual(S.skipped_unreadable_archive_report_ids, [r1.public_id].filter(Boolean));
  assert.deepStrictEqual(r1, before1, "report with unreadable archive is left byte-for-byte");
  assert.deepStrictEqual(r2, before2, "legal hold: archive untouched");
});

test("archive: if migration 0013 is not applied (column missing) deletion still works", async () => {
  const db = makeDb(); db.noArchiveCol = true;
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-2026-0011", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.failures, 0); assert.strictEqual(S.reports_deidentified, 2);
});

test("archive: an unreadable archive makes the CLI exit non-zero (5), in dry run and execute; a clean run exits 0", async () => {
  const { main } = require("../scripts/process-deletion-request");
  const saved = process.exitCode;
  const cli = async (db, args) => { installFetch(db); process.exitCode = 0; const log = console.log; console.log = () => {}; try { await main(args); } finally { console.log = log; } const c = process.exitCode; process.exitCode = saved; return c; };
  const bad = makeDb(); const r1 = withArchive(bad, 0);
  r1.analysis_archive_enc = encryptField(JSON.stringify(archiveOf()), aadArc("99999999-0000-4000-8000-000000000009")); // wrong AAD
  assert.strictEqual(await cli(bad, ["--email", REQ, "--operator", "ops.bot"]), 5, "dry run");
  assert.strictEqual(await cli(bad, ["--email", REQ, "--request-ref", "DSR-2026-0012", "--execute", "--operator", "ops.bot"]), 5, "execute");
  const good = makeDb(); withArchive(good, 0);
  assert.strictEqual(await cli(good, ["--email", REQ, "--operator", "ops.bot"]), 0);
  assert.strictEqual(await cli(good, ["--email", REQ, "--request-ref", "DSR-2026-0013", "--execute", "--operator", "ops.bot"]), 0);
});

// ── Legal item 3 (A) and item 4 (B) for the deletion script ────────────────────────────────────────
const decA = (db) => db.audit_log.filter((a) => a.action === "analysis_archive_decrypt");
const deferredA = (db) => db.audit_log.filter((a) => a.action === "deletion_request_archive_deferred");

test("A: deletion re-redacts the archive in the same run as analysis_enc and records analysis_archive_handled_at", async () => {
  const db = makeDb(); const r1 = withArchive(db, 0);
  const t0 = Date.now();
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-A1", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.failures, 0);
  assert.strictEqual(S.archives_handled, 1);
  const ts = Date.parse(r1.analysis_archive_handled_at);
  assert.ok(Number.isFinite(ts) && ts >= t0 - 1000, "handled timestamp recorded");
  const patchCall = db.calls.find((c) => c.method === "PATCH" && c.path.endsWith("/inspection_reports") && c.body && "analysis_archive_enc" in c.body);
  assert.ok(patchCall && "analysis_archive_handled_at" in patchCall.body, "handled time written with the re-encrypted archive");
});

test("B: deletion writes one archive-decrypt audit row per report, with operator and reason (ticket code), in dry run and execute", async () => {
  for (const extra of [[], ["--request-ref", "DSR-B1", "--execute"]]) {
    const db = makeDb(); const r1 = withArchive(db, 0);
    await go(db, ["--email", REQ, "--operator", "ops.bot", ...extra]);
    const a = decA(db);
    assert.strictEqual(a.length, 1);
    assert.strictEqual(a[0].meta.operator, "ops.bot");
    assert.strictEqual(a[0].meta.reason_code, extra.length ? "DSR-B1" : "dry_run");
    assert.strictEqual(a[0].target_id, r1.public_id);
  }
});

test("B: deletion without --operator does not decrypt the archive (report skipped, nothing written); email-shaped operator rejected", async () => {
  assert.throws(() => parseArgs(["--email", REQ, "--operator", "ops@example.test"]), (e) => e.code === "OPERATOR_INVALID");
  assert.throws(() => parseArgs(["--email", REQ, "--operator", "--execute"]), (e) => e.code === "MISSING_VALUE_FOR_OPERATOR");
  // --operator is required by parseArgs (clear error), dry run and execute alike
  assert.throws(() => parseArgs(["--email", REQ]), (e) => e instanceof CliError && e.code === "OPERATOR_REQUIRED");
  assert.throws(() => parseArgs(["--email", REQ, "--request-ref", "DSR-B2", "--execute"]), (e) => e.code === "OPERATOR_REQUIRED");
  // and even if run() is called directly without an operator, the archive is not decrypted and nothing is written
  const db = makeDb(); const r1 = withArchive(db, 0); const before = clone(r1);
  installFetch(db);
  const S = await run({ ...parseArgs(["--email", REQ, "--request-ref", "DSR-B2", "--execute", "--operator", "ops.bot"]), operator: null }, { log() {} });
  assert.ok(S.archive_audit_failures >= 1); assert.ok(S.failures >= 1);
  assert.deepStrictEqual(r1, before);
  assert.strictEqual(decA(db).length, 0);
});

test("A: legal hold defers archive handling (execute records a deferral); overdue (>45 days, still unhandled) is counted and exits 6", async () => {
  const { main } = require("../scripts/process-deletion-request");
  const db = makeDb(); const held = withArchive(db, 1); const heldBefore = held.analysis_archive_enc;
  await go(db, ["--email", REQ, "--request-ref", "DSR-H1", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(held.analysis_archive_enc, heldBefore);
  assert.ok(deferredA(db).some((a) => a.target_id === held.public_id && a.meta.reason_code === "legal_hold"));
  assert.strictEqual(db.audit_log.filter((a) => a.action === "deletion_request_archive_deferred").length >= 1, true);
  // fresh deferral: not overdue
  const r1 = await go(db, ["--email", REQ, "--operator", "ops.bot"]);
  assert.strictEqual(r1.S.archives_overdue, 0);
  // age the deferral by 46 days
  for (const a of deferredA(db)) a.at = new Date(Date.now() - 46 * 864e5).toISOString();
  const r2 = await go(db, ["--email", REQ, "--operator", "ops.bot"]);
  assert.strictEqual(r2.S.archives_overdue, 1);
  const saved = process.exitCode; installFetch(db); process.exitCode = 0;
  const log = console.log; console.log = () => {}; try { await main(["--email", REQ, "--operator", "ops.bot"]); } finally { console.log = log; }
  assert.strictEqual(process.exitCode, 6); process.exitCode = saved;
});

test("low: exit 5 (unreadable archive) takes precedence over exit 4 (failures); skipped rpt_ ids are listed", async () => {
  const { main } = require("../scripts/process-deletion-request");
  const db = makeDb(); const r1 = withArchive(db, 0);
  r1.analysis_archive_enc = encryptField(JSON.stringify(archiveOf()), aadArc("99999999-0000-4000-8000-000000000009"));
  db.failDeleteObjects = true;
  const cliOut = async (args) => { installFetch(db); process.exitCode = 0; const out = []; const w = process.stdout.write; process.stdout.write = (s) => { out.push(String(s)); return true; }; try { await main(args); } finally { process.stdout.write = w; } return { code: process.exitCode, out: out.join("") }; };
  const saved = process.exitCode;
  const dry = await cliOut(["--email", REQ, "--operator", "ops.bot"]);
  assert.strictEqual(dry.code, 5);
  const ex = await cliOut(["--email", REQ, "--request-ref", "DSR-X1", "--execute", "--delete-photos", "--operator", "ops.bot"]);
  const S = JSON.parse(ex.out.trim().split("\n").find((l) => l.startsWith("{")));
  assert.ok(S.failures >= 1, "photo failure counted");
  assert.strictEqual(ex.code, 5, "exit 5 not hidden by exit 4");
  assert.deepStrictEqual(S.skipped_unreadable_archive_report_ids, [r1.public_id]);
  process.exitCode = saved;
});

test("A: an archive that was deferred earlier but handled later is not counted overdue (handled_at / handled in this run)", async () => {
  const db = makeDb(); const held = withArchive(db, 1);
  await go(db, ["--email", REQ, "--request-ref", "DSR-L1", "--execute", "--operator", "ops.bot"]);
  assert.ok(deferredA(db).some((a) => a.target_id === held.public_id), "deferred under legal hold");
  for (const a of deferredA(db)) a.at = new Date(Date.now() - 46 * 864e5).toISOString();
  assert.strictEqual((await go(db, ["--email", REQ, "--operator", "ops.bot"])).S.archives_overdue, 1, "still held: overdue");
  // hold lifted; the next execute handles the archive
  held.legal_hold = false;
  const { S } = await go(db, ["--email", REQ, "--request-ref", "DSR-L2", "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(S.failures, 0);
  assert.ok(held.analysis_archive_handled_at, "handled now");
  assert.strictEqual((await go(db, ["--email", REQ, "--operator", "ops.bot"])).S.archives_overdue, 0, "handled archive is not overdue");
  // handled in the current run also excludes it
  const db2 = makeDb(); const h2 = withArchive(db2, 1);
  await go(db2, ["--email", REQ, "--request-ref", "DSR-L3", "--execute", "--operator", "ops.bot"]);
  for (const a of deferredA(db2)) a.at = new Date(Date.now() - 46 * 864e5).toISOString();
  h2.legal_hold = false;
  assert.strictEqual((await go(db2, ["--email", REQ, "--request-ref", "DSR-L4", "--execute", "--operator", "ops.bot"])).S.archives_overdue, 0);
});

test("A: the deferral audit row is written once per report, not on every run", async () => {
  const db = makeDb(); const held = withArchive(db, 1);
  for (const ref of ["DSR-O1", "DSR-O2", "DSR-O3"]) await go(db, ["--email", REQ, "--request-ref", ref, "--execute", "--operator", "ops.bot"]);
  assert.strictEqual(deferredA(db).filter((a) => a.target_id === held.public_id || a.target_id === held.id).length, 1);
  assert.strictEqual(held.analysis_archive_handled_at ?? null, null);
});
