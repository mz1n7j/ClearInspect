// scripts/migrate-legacy-analysis.js: archive raw legacy analysis + excerpt into analysis_archive_enc, verify, then publish the
// redacted form (migrate step) and approve migrated rows after staff review (--approve step).
// Synthetic fixtures only; Supabase is an in-memory stub. Never prints values.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.PUBLIC_ID_HMAC_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.BLIND_INDEX_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.CRON_SECRET = "cron-test";
const { encryptField, decryptField, publicId } = require("../server/privacy/crypto");
const { assertPublishable } = require("../server/privacy/redact");
const { toLegacyReportView, toPublicAnalysis, LEGACY_REPORT_FORBIDDEN_KEYS } = require("../server/privacy/allowlist");
const { parseArgs, run, runApprove, buildPublishable, CliError, ARCHIVE_KIND } = require("../scripts/migrate-legacy-analysis");

const aadP = (id) => "inspection_reports:" + id + ":pii";
const aadA = (id) => "inspection_reports:" + id + ":analysis_archive";
const aadEnc = (id) => "inspection_reports:" + id + ":analysis";
const NAME = "Quillon Fernsby", CO = "Fernsby Quillon Inspections LLC", LIC = "TX-99017";
const ADDR = "742 Evergreen Terrace, Springfield, TX 78701", BUYER = "marla.tennant@example.test";
const IDENTITY_STRINGS = [NAME, "Fernsby", "Quillon", LIC, "742 Evergreen", BUYER, "marla.tennant", "Tennant"];
const rid = (n) => "11111111-0000-4000-8000-00000000000" + n;
const REVIEWER = "33333333-0000-4000-8000-000000000001";

const rawAnalysis = (n) => ({
  trustScore: 70 + n, balanceScore: 60, completenessScore: 80, technicalScore: 75, objectivityScore: 65,
  inspectorGrade: "C", fraudRisk: "Low", redFlags: ["Vague wording"], homeAgeContext: "Built in the 1990s.",
  summary: "Inspection by " + NAME + " of " + ADDR + " found moderate roof wear. Contact " + BUYER + ".",
  dealBreakers: [{ item: "Foundation crack near " + ADDR, severity: "critical", recommendation: "Engineer review. " + NAME + " did not measure it." }],
  notableIssues: [{ item: "Roof flashing", severity: "major", recommendation: "Repair" }, { item: "Water heater", severity: "moderate", recommendation: "Service" }],
  minorObservations: [{ item: "Loose door handle", severity: "minor" }],
  strengths: ["Clear photos"], concerns: ["License " + LIC + " not shown"], biasIndicators: ["Cosmetic overreach"],
  recommendation: "Negotiate repairs.",
  emailBuyer: "Dear Buyer,\nWe found moderate roof wear at " + ADDR + ".\nSincerely,\nThe Team",
  emailSeller: "Dear Seller,\nPlease review the roof.\nSincerely,\nThe Team",
  emailRealtor: "Dear Agent,\nThe report is ready.\nSincerely,\nThe Team",
});
// Legacy rows as they are in prod: review_status pending (set by the owner), raw analysis_data, raw excerpt, empty analysis_enc.
const mkRow = (n, over = {}) => ({
  id: rid(n), public_id: "rpt_TestPublicId00000000" + n, review_status: "pending", legal_hold: false,
  pii_enc: encryptField(JSON.stringify({ inspectorName: NAME, companyName: CO, licenseNo: LIC, propertyAddress: ADDR, buyerEmail: BUYER }), aadP(rid(n))),
  analysis_data: rawAnalysis(n), analysis_enc: null, analysis_archive_enc: null,
  report_text_excerpt: "Raw excerpt: " + NAME + " inspected " + ADDR + " for " + BUYER + ".",
  inspector_name: null, company_name: null, license_no: null, property_address: null, buyer_email: null, seller_email: null, realtor_email: null,
  reviewed_by: null, reviewed_at: null, published_at: null,
  ...over,
});

function makeDb(rows, opt = {}) {
  const calls = [];
  const clone = (x) => JSON.parse(JSON.stringify(x));
  return {
    rows, calls,
    async all() { return clone(rows); },
    async one(id) { if (opt.throwOnOneFor === id) throw new Error("network"); const r = rows.find((x) => x.id === id); return r ? clone(r) : null; },
    async profiles() { return clone(opt.profiles || []); },
    async audit(entry) { calls.push({ audit: entry.action, entry }); return !opt.failAudit; },
    async patch(id, patch, guard = "") {
      if (opt.throwOnPatchFor === id) throw new Error("network");
      calls.push({ id, keys: Object.keys(patch), guard });
      const isArchive = "analysis_archive_enc" in patch;
      if (isArchive && opt.failArchiveWrite) return 0;
      if (!isArchive && "analysis_data" in patch && opt.failPublish) return 0;
      if ("review_status" in patch && opt.failApproveWrite) return 0;
      const q = new URLSearchParams(guard.replace(/^&/, ""));
      const r = rows.find((x) => x.id === id);
      if (!r) return 0;
      const enc = q.get("analysis_archive_enc");
      if (enc === "is.null" && r.analysis_archive_enc !== null) return 0;
      if (enc === "not.is.null" && r.analysis_archive_enc === null) return 0;
      if (q.get("legal_hold") === "eq.false" && r.legal_hold !== false) return 0;
      if (q.get("review_status") && r.review_status !== q.get("review_status").replace(/^eq\./, "")) return 0;
      if (isArchive && opt.dropArchivedAt) { const { analysis_archived_at, ...rest } = patch; Object.assign(r, clone(rest)); return 1; } // DB silently ignored the timestamp
      if (isArchive && opt.corruptArchive) { Object.assign(r, { ...patch, analysis_archive_enc: encryptField(JSON.stringify({ kind: ARCHIVE_KIND, analysis_data: {}, report_text_excerpt: null }), aadA(id)) }); return 1; }
      Object.assign(r, clone(patch));
      return 1;
    },
  };
}
const leaks = (v) => IDENTITY_STRINGS.filter((s) => JSON.stringify(v).toLowerCase().includes(s.toLowerCase()));
const writes = (db) => db.calls.filter((c) => c.keys);

test("parseArgs: dry run is the default, --confirm is required to write, --approve flags validated", () => {
  assert.strictEqual(parseArgs(["--operator", OP, "--reason", "test_reason"]).confirm, false);
  assert.strictEqual(parseArgs(["--confirm", "--operator", OP, "--reason", "test_reason"]).confirm, true);
  assert.deepStrictEqual(parseArgs(["--approve", "--reviewed-by", REVIEWER, "--operator", "ops.bot", "--reason", "staff_read", "--ids", "a, b"]).ids, ["a", "b"]);
  assert.throws(() => parseArgs(["--execute"]), /UNKNOWN_ARGUMENT/);
  assert.throws(() => parseArgs(["--reviewed-by", REVIEWER]), /REVIEWED_BY_ONLY_WITH_APPROVE/);
  assert.throws(() => parseArgs(["--ids", ""]), /IDS_EMPTY/);
});

test("dry run: counts only, simulates archive + gate, writes nothing, prints no PII", async () => {
  const db = makeDb([mkRow(1), mkRow(2)]); const out = [];
  const S = await run({ ...parseArgs(["--operator", OP, "--reason", "test_reason"]) }, { db, log: (s) => out.push(s) });
  assert.strictEqual(S.mode, "dry-run");
  assert.strictEqual(S.scanned, 2); assert.strictEqual(S.would_migrate, 2); assert.strictEqual(S.migrated, 0);
  assert.strictEqual(S.excerpts_to_null, 2); assert.strictEqual(S.failures, 0);
  assert.strictEqual(writes(db).length, 0, "no PATCH in dry run");
  assert.ok(db.rows[0].analysis_data.summary.includes(NAME), "row untouched");
  assert.deepStrictEqual(leaks(out.join("")), []);
  const parsed = JSON.parse(out[0]);
  assert.deepStrictEqual(Object.keys(parsed).filter((k) => typeof parsed[k] !== "number" && k !== "mode"), []);
});

test("migrate PENDING rows: archive in analysis_archive_enc (distinct AAD), redacted analysis_data, excerpt nulled, review_status and analysis_enc untouched", async () => {
  const pendingEnc = encryptField(JSON.stringify({ summary: "awaiting review" }), aadEnc(rid(2)));
  const rows = [mkRow(1), mkRow(2, { analysis_enc: pendingEnc, analysis_data: null, report_text_excerpt: null })];
  const raw0 = JSON.parse(JSON.stringify(rows[0].analysis_data)); const ex0 = rows[0].report_text_excerpt;
  const db = makeDb(rows);
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: () => {} });
  assert.strictEqual(S.migrated, 1); assert.strictEqual(S.migrated_pending, 1); assert.strictEqual(S.skipped_nothing_to_migrate, 1);
  assert.strictEqual(S.excerpts_nulled, 1); assert.strictEqual(S.failures, 0);
  const r = rows[0];
  const arch = JSON.parse(decryptField(r.analysis_archive_enc, aadA(r.id)));
  assert.strictEqual(arch.kind, ARCHIVE_KIND);
  assert.deepStrictEqual(arch.analysis_data, raw0);
  assert.strictEqual(arch.report_text_excerpt, ex0);
  assert.throws(() => decryptField(r.analysis_archive_enc, aadA(rid(9))), "bound to the row id");
  assert.throws(() => decryptField(r.analysis_archive_enc, aadEnc(r.id)), "distinct from the analysis_enc AAD");
  assert.ok(!JSON.stringify(r.analysis_archive_enc).includes("Fernsby"), "ciphertext only");
  assert.strictEqual(r.analysis_enc, null, "analysis_enc untouched");
  assert.strictEqual(rows[1].analysis_enc, pendingEnc, "a real pending analysis_enc is untouched");
  assert.strictEqual(r.review_status, "pending");
  assert.strictEqual(r.report_text_excerpt, null);
  assert.deepStrictEqual(leaks(r.analysis_data), []);
  assert.doesNotThrow(() => assertPublishable(r.analysis_data, [NAME, CO, LIC, ADDR, BUYER]));
  assert.deepStrictEqual(writes(db).map((c) => c.keys.join()), ["analysis_archive_enc,analysis_archived_at", "report_text_excerpt,analysis_data"]);
  assert.match(writes(db)[0].guard, /analysis_archive_enc=is\.null/);
  assert.match(writes(db)[1].guard, /analysis_archive_enc=not\.is\.null/);
});

test("the migrate step never writes review_status, reviewed_by/at, published_at or analysis_enc and has no status guard", async () => {
  const rows = [mkRow(1), mkRow(2, { review_status: "approved" }), mkRow(3, { review_status: "rejected" })];
  const db = makeDb(rows);
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: () => {} });
  assert.strictEqual(S.migrated, 3);
  assert.deepStrictEqual([S.migrated_pending, S.migrated_approved, S.migrated_other_status], [1, 1, 1]);
  const keys = new Set(writes(db).flatMap((c) => c.keys));
  assert.deepStrictEqual([...keys].sort(), ["analysis_archive_enc", "analysis_archived_at", "analysis_data", "report_text_excerpt"]);
  assert.ok(writes(db).every((c) => !/review_status/.test(c.guard)), "no review_status guard");
  assert.deepStrictEqual(rows.map((r) => r.review_status), ["pending", "approved", "rejected"]);
  assert.ok(rows.every((r) => r.reviewed_by === null && r.reviewed_at === null && r.published_at === null));
  const src = fs.readFileSync(path.join(__dirname, "../scripts/migrate-legacy-analysis.js"), "utf8");
  const migrateBody = src.slice(src.indexOf("async function run("), src.indexOf("// ── APPROVE"));
  assert.ok(!/review_status\s*[:=]\s*["']/.test(migrateBody) && !/analysis_enc/.test(migrateBody.replace(/analysis_enc[^\n]*belongs[^\n]*/g, "")), "migrate code never references analysis_enc or sets review_status");
});

test("staff decision: stored form keeps the staff keys and party-email drafts (redacted) because the app reads them from analysis_data", async () => {
  const rows = [mkRow(1)]; await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows), log: () => {} });
  const a = rows[0].analysis_data;
  for (const k of ["fraudRisk", "inspectorGrade", "redFlags", "trustScore", "emailBuyer", "emailSeller", "emailRealtor"]) assert.ok(k in a, k);
  assert.ok(String(a.emailBuyer).length > 10);
  const staff = toPublicAnalysis(a, { staff: true }), pub = toPublicAnalysis(a, {});
  assert.strictEqual(staff.fraudRisk, "Low"); assert.strictEqual(staff.inspectorGrade, "C");
  for (const k of ["fraudRisk", "inspectorGrade", "redFlags", "emailBuyer", "emailSeller", "emailRealtor"]) assert.ok(!(k in pub), "non-staff never sees " + k);
});

test("idempotent: a second confirm run finds everything already migrated and writes nothing", async () => {
  const rows = [mkRow(1), mkRow(2)]; await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows), log: () => {} });
  const db2 = makeDb(rows);
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: db2, log: () => {} });
  assert.strictEqual(S.already_migrated, 2); assert.strictEqual(S.migrated, 0); assert.strictEqual(S.failures, 0);
  assert.strictEqual(writes(db2).length, 0);
});

test("a row whose analysis_data is already the clean publishable form (no excerpt) is left alone", async () => {
  const known = [NAME, CO, LIC, ADDR, BUYER, "marla", "tennant"];
  const clean = buildPublishable(rawAnalysis(1), known);
  const rows = [mkRow(1, { analysis_data: clean, report_text_excerpt: null })];
  const db = makeDb(rows);
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: () => {} });
  assert.strictEqual(S.skipped_already_clean, 1); assert.strictEqual(S.migrated, 0); assert.strictEqual(writes(db).length, 0);
});

test("--ids limits the run (uuid or public id)", async () => {
  const rows = [mkRow(1), mkRow(2), mkRow(3)];
  const S = await run({ confirm: true, operator: OP, reason: "test_reason", ids: [rows[0].id, rows[2].public_id] }, { db: makeDb(rows), log: () => {} });
  assert.strictEqual(S.scanned, 2); assert.strictEqual(S.migrated, 2);
  assert.ok(rows[1].analysis_data.summary.includes(NAME));
});

test("fail closed: archive write fails -> analysis_data and excerpt untouched, no publish attempted", async () => {
  const rows = [mkRow(1)]; const before = JSON.stringify(rows[0]);
  const db = makeDb(rows, { failArchiveWrite: true });
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: () => {} });
  assert.strictEqual(S.failed_archive_write, 1); assert.strictEqual(S.migrated, 0); assert.strictEqual(S.failures, 1);
  assert.strictEqual(JSON.stringify(rows[0]), before);
  assert.ok(writes(db).every((c) => c.keys.includes("analysis_archive_enc")), "never reached publish");
});

test("fail closed: archive that does not verify (wrong content stored) -> plaintext is NOT replaced", async () => {
  const rows = [mkRow(1)]; const raw = JSON.stringify(rows[0].analysis_data); const ex = rows[0].report_text_excerpt;
  const db = makeDb(rows, { corruptArchive: true });
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: () => {} });
  assert.strictEqual(S.failed_archive_verify, 1); assert.strictEqual(S.migrated, 0);
  assert.strictEqual(JSON.stringify(rows[0].analysis_data), raw);
  assert.strictEqual(rows[0].report_text_excerpt, ex);
  assert.ok(writes(db).every((c) => c.keys.includes("analysis_archive_enc")), "no publish patch");
});

test("fail closed: PII gate failure -> nothing written (dry run and confirm both count it)", async () => {
  const gate = () => { const e = new Error("blocked"); e.code = "PII_GATE_BLOCKED"; throw e; };
  for (const confirm of [false, true]) {
    const rows = [mkRow(1)]; const before = JSON.stringify(rows[0]);
    const db = makeDb(rows);
    const S = await run({ confirm, operator: OP, reason: "test_reason" }, { db, gate, log: () => {} });
    assert.strictEqual(S.failed_gate, 1); assert.strictEqual(S.migrated, 0); assert.strictEqual(S.would_migrate, 0);
    assert.strictEqual(writes(db).length, 0); assert.strictEqual(JSON.stringify(rows[0]), before);
  }
});

test("non-object analysis_data (string, array, number, boolean) is a gate failure before any write", async () => {
  for (const bad of ["{\"summary\":\"x\"}", ["a"], 42, true]) {
    for (const confirm of [false, true]) {
      const rows = [mkRow(1, { analysis_data: bad })]; const before = JSON.stringify(rows[0]);
      const db = makeDb(rows);
      const S = await run({ confirm, operator: OP, reason: "test_reason" }, { db, log: () => {} });
      assert.strictEqual(S.failed_gate, 1, JSON.stringify(bad)); assert.strictEqual(S.failures, 1);
      assert.strictEqual(S.would_migrate + S.migrated, 0);
      assert.strictEqual(writes(db).length, 0); assert.strictEqual(JSON.stringify(rows[0]), before);
    }
  }
});

test("per-row isolation: a network error on one row is counted and the run continues", async () => {
  for (const opt of [{ throwOnPatchFor: rid(2) }, { throwOnOneFor: rid(2) }]) {
    const rows = [mkRow(1), mkRow(2), mkRow(3)];
    const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows, opt), log: () => {} });
    assert.strictEqual(S.failed_unexpected + S.failed_archive_verify, 1, JSON.stringify(opt));
    assert.strictEqual(S.migrated, 2); assert.strictEqual(S.failures, 1);
    assert.deepStrictEqual(leaks(rows[0].analysis_data), []); assert.deepStrictEqual(leaks(rows[2].analysis_data), []);
    assert.ok(rows[1].analysis_data.summary.includes(NAME), "the failed row keeps its raw data (nothing was published)");
  }
});

test("publish write fails after a verified archive -> raw stays, row resumes cleanly on the next run", async () => {
  const rows = [mkRow(1)];
  const S1 = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows, { failPublish: true }), log: () => {} });
  assert.strictEqual(S1.failed_publish_write, 1);
  assert.ok(rows[0].analysis_archive_enc && rows[0].analysis_data.summary.includes(NAME), "archived, not yet published");
  const S2 = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows), log: () => {} });
  assert.strictEqual(S2.resumed, 1); assert.strictEqual(S2.migrated, 1); assert.strictEqual(S2.failures, 0);
  assert.deepStrictEqual(leaks(rows[0].analysis_data), []); assert.strictEqual(rows[0].report_text_excerpt, null);
});

test("skips (fail closed): legal hold, unreadable vault, no identity, unreadable/foreign archive, archive drift; status is not a filter", async () => {
  const noId = mkRow(5, { pii_enc: encryptField("{}", aadP(rid(5))) });
  const foreign = mkRow(6, { analysis_archive_enc: encryptField(JSON.stringify({ summary: "not an archive" }), aadA(rid(6))) });
  const drift = mkRow(7);
  const tmp = [drift]; await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(tmp, { failPublish: true }), log: () => {} });
  drift.analysis_data = { ...drift.analysis_data, summary: "edited after archive" };
  const rows = [mkRow(1, { legal_hold: true }), mkRow(3, { pii_enc: { v: 1, ct: "AA", iv: "AA", tag: "AA", wdek: "AA", wiv: "AA", wtag: "AA" } }), noId, foreign, drift,
    mkRow(8, { analysis_data: null, report_text_excerpt: null })];
  const snapshot = JSON.stringify(rows);
  const db = makeDb(rows);
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: () => {} });
  assert.strictEqual(S.skipped_legal_hold, 1); assert.strictEqual(S.skipped_vault_undecryptable, 1);
  assert.strictEqual(S.skipped_no_identity, 1); assert.strictEqual(S.skipped_archive_unreadable, 1); assert.strictEqual(S.skipped_archive_mismatch, 1);
  assert.strictEqual(S.skipped_nothing_to_migrate, 1); assert.strictEqual(S.migrated, 0); assert.strictEqual(S.failures, 0);
  assert.strictEqual(writes(db).length, 0); assert.strictEqual(JSON.stringify(rows), snapshot);
});

test("legacy plaintext identity columns still on the row also feed redaction (vault first, then columns)", async () => {
  const rows = [mkRow(1, { pii_enc: encryptField(JSON.stringify({ inspectorName: NAME }), aadP(rid(1))), company_name: CO, license_no: LIC, property_address: ADDR, buyer_email: BUYER })];
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows), log: () => {} });
  assert.strictEqual(S.migrated, 1); assert.deepStrictEqual(leaks(rows[0].analysis_data), []);
});

test("config errors: missing PII_KEK_B64 / Supabase env fail before any read; missing 0013 column is reported", async () => {
  const db = makeDb([mkRow(1)]); let called = false; db.all = async () => { called = true; return []; };
  const kek = process.env.PII_KEK_B64; delete process.env.PII_KEK_B64;
  try { await assert.rejects(run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: () => {} }), /PII_KEK_B64_NOT_CONFIGURED/); } finally { process.env.PII_KEK_B64 = kek; }
  assert.strictEqual(called, false);
  const url = process.env.SUPABASE_URL; delete process.env.SUPABASE_URL;
  try { await assert.rejects(run({ confirm: false, operator: OP, reason: "test_reason" }, { log: () => {} }), /SUPABASE_NOT_CONFIGURED/); } finally { process.env.SUPABASE_URL = url; }
  const orig = global.fetch;
  global.fetch = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ code: "42703", message: "column inspection_reports.analysis_archive_enc does not exist" }) });
  try { await assert.rejects(run({ confirm: false, operator: OP, reason: "test_reason" }, { log: () => {} }), /ARCHIVE_COLUMN_MISSING_APPLY_MIGRATION_0013/); } finally { global.fetch = orig; }
});

test("migration 0013 adds analysis_archive_enc (additive, idempotent, no data)", () => {
  const dir = path.join(__dirname, "../db/migrations");
  const f = fs.readdirSync(dir).filter((n) => /^0013_/.test(n));
  assert.deepStrictEqual(f, ["0013_analysis_archive_enc.sql"]);
  const sql = fs.readFileSync(path.join(dir, f[0]), "utf8");
  assert.match(sql, /add column if not exists analysis_archive_enc jsonb/);
  assert.ok(!/\b(insert|update|delete|drop)\b/i.test(sql.replace(/--[^\n]*/g, "").replace(/'[^']*'/g, "")));
});

test("retention and the API never write analysis_archive_enc", () => {
  const root = path.join(__dirname, "..");
  const files = ["server/retention.js", "api/retention.js", "api/analyze.js", "api/share.js", "api/disputes.js", "api/inspector.js", "api/yearly.js"];
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    const code = src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    if (f === "api/analyze.js") assert.ok(/refused: protected column/.test(code), "sbPatch refuses the column");
    assert.ok(!/analysis_archive_enc\s*:/.test(code), f + " must not set analysis_archive_enc");
  }
});

// ── APPROVE step ───────────────────────────────────────────────────────────────────────────────────────────────
const migratedRows = async (n = 2, over = {}) => { const rows = Array.from({ length: n }, (_, i) => mkRow(i + 1, over)); await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows), log: () => {} }); return rows; };
const OP = "ops.bot";
const STAFF = [{ id: REVIEWER, role: "admin" }, { id: "33333333-0000-4000-8000-000000000002", role: "buyer" }];

test("approve: dry run by default (counts only, no writes); validates the reviewer", async () => {
  const rows = await migratedRows(2); const db = makeDb(rows, { profiles: STAFF }); const out = [];
  const S = await runApprove({ reason: "staff_read",  approve: true, operator: OP, reviewedBy: REVIEWER }, { db, log: (s) => out.push(s) });
  assert.strictEqual(S.mode, "approve-dry-run"); assert.strictEqual(S.would_approve, 2); assert.strictEqual(S.approved, 0);
  assert.strictEqual(writes(db).length, 0); assert.ok(rows.every((r) => r.review_status === "pending"));
  assert.deepStrictEqual(leaks(out.join("")), []);
});

test("approve --confirm: audit row first per report, then review_status/reviewed_by/reviewed_at/published_at; analysis data untouched", async () => {
  const rows = await migratedRows(2); const snap = rows.map((r) => JSON.stringify([r.analysis_data, r.analysis_archive_enc, r.analysis_enc]));
  const db = makeDb(rows, { profiles: STAFF });
  const S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: rows.map((r) => r.id), reviewedBy: REVIEWER }, { db, log: () => {} });
  assert.strictEqual(S.approved, 2); assert.strictEqual(S.failures, 0);
  for (const r of rows) {
    assert.strictEqual(r.review_status, "approved"); assert.strictEqual(r.reviewed_by, REVIEWER);
    assert.ok(r.reviewed_at && r.published_at);
  }
  assert.deepStrictEqual(rows.map((r) => JSON.stringify([r.analysis_data, r.analysis_archive_enc, r.analysis_enc])), snap);
  const order = db.calls.filter((c) => !c.audit || c.audit !== "analysis_archive_decrypt").map((c) => (c.audit ? "A" : "P")).join("");
  assert.strictEqual(order, "APAP", "audit precedes each publish");
  const a = db.calls.find((c) => c.audit && c.audit !== "analysis_archive_decrypt").entry;
  assert.deepStrictEqual([a.actor, a.action, a.target_type, a.item_count], [REVIEWER, "review_approve", "report", 1]);
  assert.match(a.target_id, /^rpt_/); assert.ok(a.request_id);
  assert.ok(!JSON.stringify(db.calls.map((c) => c.entry)).match(/Fernsby|Evergreen|example\.test/), "audit has no PII");
  assert.match(db.calls.find((c) => c.keys).guard, /review_status=eq\.pending/);
  // idempotent: approved rows are not pending any more
  const S2 = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: rows.map((r) => r.id), reviewedBy: REVIEWER }, { db: makeDb(rows, { profiles: STAFF }), log: () => {} });
  assert.strictEqual(S2.skipped_not_pending, 2); assert.strictEqual(S2.approved, 0);
});

test("approve --ids approves only the named reports", async () => {
  const rows = await migratedRows(3);
  const S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, reviewedBy: REVIEWER, ids: [rows[1].public_id] }, { db: makeDb(rows, { profiles: STAFF }), log: () => {} });
  assert.strictEqual(S.scanned, 1); assert.strictEqual(S.approved, 1);
  assert.deepStrictEqual(rows.map((r) => r.review_status), ["pending", "approved", "pending"]);
});

test("approve fails closed: no audit -> no publish; failed write is audited; unmigrated, legal-hold and gate-failing rows are skipped", async () => {
  let rows = await migratedRows(1);
  let db = makeDb(rows, { profiles: STAFF, failAudit: true });
  let S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: rows.map((r) => r.id), reviewedBy: REVIEWER }, { db, log: () => {} });
  assert.strictEqual(S.failed_archive_audit, 1); assert.strictEqual(S.approved, 0); assert.strictEqual(rows[0].review_status, "pending");
  assert.ok(!db.calls.some((c) => c.keys), "no PATCH without an audit row");

  rows = await migratedRows(1); db = makeDb(rows, { profiles: STAFF, failApproveWrite: true });
  S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: rows.map((r) => r.id), reviewedBy: REVIEWER }, { db, log: () => {} });
  assert.strictEqual(S.failed_approve_write, 1); assert.strictEqual(rows[0].review_status, "pending");
  assert.deepStrictEqual(db.calls.filter((c) => c.audit && c.audit !== "analysis_archive_decrypt").map((c) => c.audit), ["review_approve", "review_approve_failed"]);

  const unmigrated = mkRow(1); // raw data, no archive
  const held = (await migratedRows(1, {}))[0]; held.legal_hold = true;
  const excerpt = (await migratedRows(1))[0]; excerpt.report_text_excerpt = "left over";
  const leaky = (await migratedRows(1))[0]; leaky.analysis_data = { ...leaky.analysis_data, summary: "Call " + BUYER };
  const nonObj = (await migratedRows(1))[0]; nonObj.analysis_data = "text";
  const all = [unmigrated, held, excerpt, leaky, nonObj].map((r, i) => ({ ...r, id: rid(i + 1), public_id: "rpt_x" + i }));
  // re-encrypt vault/archive under the new ids is unnecessary: unmigrated has none; others fail on AAD -> counted as not migrated
  const db2 = makeDb(all, { profiles: STAFF });
  S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: all.map((r) => r.id), reviewedBy: REVIEWER }, { db: db2, log: () => {} });
  assert.strictEqual(S.approved, 0); assert.strictEqual(writes(db2).length, 0);
  assert.strictEqual(S.skipped_legal_hold, 1); assert.ok(S.skipped_not_migrated >= 3);
});

test("approve gate: a migrated row edited to contain identity text is refused", async () => {
  const rows = await migratedRows(1); rows[0].analysis_data = { ...rows[0].analysis_data, summary: "Prepared by " + NAME };
  const db = makeDb(rows, { profiles: STAFF });
  const S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: rows.map((r) => r.id), reviewedBy: REVIEWER }, { db, log: () => {} });
  assert.strictEqual(S.failed_gate, 1); assert.strictEqual(S.approved, 0); assert.strictEqual(writes(db).length, 0);
});

test("approve reviewer: required, must be staff; a usr_ ref resolves to the staff user id", async () => {
  const rows = await migratedRows(1);
  await assert.rejects(runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: rows.map((r) => r.id) }, { db: makeDb(rows, { profiles: STAFF }), log: () => {} }), /REVIEWED_BY_REQUIRED/);
  await assert.rejects(runApprove({ reason: "staff_read",  approve: true, operator: OP, reviewedBy: "someone" }, { db: makeDb(rows, { profiles: STAFF }), log: () => {} }), /REVIEWED_BY_INVALID/);
  await assert.rejects(runApprove({ reason: "staff_read",  approve: true, operator: OP, reviewedBy: STAFF[1].id }, { db: makeDb(rows, { profiles: [STAFF[1]] }), log: () => {} }), /REVIEWER_NOT_STAFF/);
  await assert.rejects(runApprove({ reason: "staff_read",  approve: true, operator: OP, reviewedBy: "33333333-0000-4000-8000-0000000000ff" }, { db: makeDb(rows, { profiles: [] }), log: () => {} }), /REVIEWER_NOT_STAFF/);
  const ref = publicId("usr", REVIEWER);
  const S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: rows.map((r) => r.id), reviewedBy: ref }, { db: makeDb(rows, { profiles: STAFF }), log: () => {} });
  assert.strictEqual(S.approved, 1); assert.strictEqual(rows[0].reviewed_by, REVIEWER);
  await assert.rejects(runApprove({ reason: "staff_read",  approve: true, operator: OP, reviewedBy: publicId("usr", "33333333-0000-4000-8000-0000000000aa") }, { db: makeDb(rows, { profiles: STAFF }), log: () => {} }), /REVIEWER_NOT_STAFF/);
});


// ── QA round: approval must match the redacted archive, --ids on confirm, operator in the audit meta ─────────────
test("approve: refuses a migrated row whose analysis_data is not the redacted form of the archive (edited after migration)", async () => {
  const rows = await migratedRows(1);
  rows[0].analysis_data = { ...rows[0].analysis_data, summary: "Staff rewrote this summary without PII." };
  const db = makeDb(rows, { profiles: STAFF });
  const S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: [rows[0].id], reviewedBy: REVIEWER }, { db, log: () => {} });
  assert.strictEqual(S.failed_edited, 1); assert.strictEqual(S.failures, 1); assert.strictEqual(S.approved, 0);
  assert.strictEqual(writes(db).length, 0); assert.strictEqual(rows[0].review_status, "pending");
  const D = await runApprove({ reason: "staff_read",  approve: true, operator: OP, reviewedBy: REVIEWER }, { db: makeDb(rows, { profiles: STAFF }), log: () => {} });
  assert.strictEqual(D.failed_edited, 1); assert.strictEqual(D.would_approve, 0);
  // a benign edit that only changes a non-text field is an edit too
  const rows2 = await migratedRows(1); rows2[0].analysis_data = { ...rows2[0].analysis_data, trustScore: 12 };
  const S2 = await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: [rows2[0].id], reviewedBy: REVIEWER }, { db: makeDb(rows2, { profiles: STAFF }), log: () => {} });
  assert.strictEqual(S2.failed_edited, 1);
});

test("approve --allow-edited: bypasses the equality check only when explicit, still gated, and is recorded in the audit meta", async () => {
  const rows = await migratedRows(1);
  rows[0].analysis_data = { ...rows[0].analysis_data, summary: "Staff rewrote this summary without PII." };
  const db = makeDb(rows, { profiles: STAFF });
  const S = await runApprove({ reason: "staff_read",  approve: true, confirm: true, allowEdited: true, operator: OP, ids: [rows[0].id], reviewedBy: REVIEWER }, { db, log: () => {} });
  assert.strictEqual(S.approved, 1); assert.strictEqual(rows[0].review_status, "approved");
  const meta = db.calls.find((c) => c.audit && c.audit !== "analysis_archive_decrypt").entry.meta;
  assert.strictEqual(meta.allow_edited, true); assert.strictEqual(meta.operator, OP);
  // the gate still applies with --allow-edited
  const leaky = await migratedRows(1); leaky[0].analysis_data = { ...leaky[0].analysis_data, summary: "Prepared by " + NAME };
  const S2 = await runApprove({ reason: "staff_read",  approve: true, confirm: true, allowEdited: true, operator: OP, ids: [leaky[0].id], reviewedBy: REVIEWER }, { db: makeDb(leaky, { profiles: STAFF }), log: () => {} });
  assert.strictEqual(S2.failed_gate, 1); assert.strictEqual(S2.approved, 0);
  // an unedited row records allow_edited false
  const plain = await migratedRows(1); const db3 = makeDb(plain, { profiles: STAFF });
  await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: [plain[0].id], reviewedBy: REVIEWER }, { db: db3, log: () => {} });
  assert.strictEqual(db3.calls.find((c) => c.audit && c.audit !== "analysis_archive_decrypt").entry.meta.allow_edited, false);
});

test("approve: --confirm requires --ids (CLI and API); dry run may omit them", async () => {
  assert.throws(() => parseArgs(["--approve", "--reviewed-by", REVIEWER, "--operator", OP, "--reason", "staff_read", "--confirm"]), /IDS_REQUIRED_FOR_APPROVE_CONFIRM/);
  assert.strictEqual(parseArgs(["--approve", "--reviewed-by", REVIEWER, "--operator", OP, "--reason", "staff_read", "--confirm", "--ids", rid(1)]).confirm, true);
  assert.strictEqual(parseArgs(["--approve", "--reviewed-by", REVIEWER, "--operator", OP, "--reason", "staff_read"]).ids, null);
  const rows = await migratedRows(2); const db = makeDb(rows, { profiles: STAFF });
  await assert.rejects(runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, reviewedBy: REVIEWER }, { db, log: () => {} }), /IDS_REQUIRED_FOR_APPROVE_CONFIRM/);
  await assert.rejects(runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: OP, ids: [], reviewedBy: REVIEWER }, { db, log: () => {} }), /IDS_REQUIRED_FOR_APPROVE_CONFIRM/);
  assert.strictEqual(writes(db).length, 0);
  // migrate --confirm does not need --ids
  assert.strictEqual(parseArgs(["--confirm", "--operator", OP, "--reason", "test_reason"]).confirm, true);
});

test("approve: --operator is required, validated, and recorded in the audit meta of every approval (including a failed write)", async () => {
  assert.throws(() => parseArgs(["--approve", "--reviewed-by", REVIEWER]), /OPERATOR_REQUIRED/);
  assert.throws(() => parseArgs(["--approve", "--reviewed-by", REVIEWER, "--operator", "has spaces"]), /OPERATOR_INVALID/);
  assert.throws(() => parseArgs(["--approve", "--reviewed-by", REVIEWER, "--operator", "x".repeat(65)]), /OPERATOR_INVALID/);
  assert.throws(() => parseArgs(["--operator", OP]), /REASON_REQUIRED/);
  assert.throws(() => parseArgs(["--allow-edited"]), /ALLOW_EDITED_ONLY_WITH_APPROVE/);
  assert.strictEqual(parseArgs(["--approve", "--operator", "ops.bot-1", "--reason", "staff_read", "--reviewed-by", REVIEWER]).operator, "ops.bot-1");
  const rows = await migratedRows(1);
  await assert.rejects(runApprove({ reason: "staff_read",  approve: true, reviewedBy: REVIEWER }, { db: makeDb(rows, { profiles: STAFF }), log: () => {} }), /OPERATOR_REQUIRED/);
  const db = makeDb(rows, { profiles: STAFF });
  await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: "ryan.ops", ids: [rows[0].id], reviewedBy: REVIEWER }, { db, log: () => {} });
  const a = db.calls.find((c) => c.audit && c.audit !== "analysis_archive_decrypt").entry;
  assert.strictEqual(a.meta.operator, "ryan.ops"); assert.strictEqual(a.actor, REVIEWER, "reviewed_by stays the reviewer");
  const f = await migratedRows(1); const db2 = makeDb(f, { profiles: STAFF, failApproveWrite: true });
  await runApprove({ reason: "staff_read",  approve: true, confirm: true, operator: "ryan.ops", ids: [f[0].id], reviewedBy: REVIEWER }, { db: db2, log: () => {} });
  assert.deepStrictEqual(db2.calls.filter((c) => c.audit && c.audit !== "analysis_archive_decrypt").map((c) => c.audit), ["review_approve", "review_approve_failed"]);
  assert.strictEqual(db2.calls.find((c) => c.audit).entry.meta.operator, "ryan.ops");
  // survives the audit writer's meta whitelist
  const { cleanMeta } = require("../server/audit");
  assert.deepStrictEqual(cleanMeta({ operator: "ryan.ops", allow_edited: true, result: "approved" }), { operator: "ryan.ops", allow_edited: true, result: "approved" });
});

test("approve audit meta reaches the database: the writer keeps operator and allow_edited", async () => {
  const { writeAudit } = require("../server/audit");
  const orig = global.fetch; let sent = null;
  global.fetch = async (url, opts) => { sent = JSON.parse(opts.body); return { ok: true, status: 201, text: async () => "" }; };
  try { assert.strictEqual(await writeAudit({ SB: "http://sb.local", SK: "k" }, { actor: REVIEWER, action: "review_approve", meta: { operator: "ryan.ops", allow_edited: true, secret_note: "drop" } }), true); }
  finally { global.fetch = orig; }
  assert.deepStrictEqual(sent.meta, { operator: "ryan.ops", allow_edited: true });
});

// ── downstream: migrated rows still work for public views and aggregates ─────────────────────────────────────
const migrated = async (n, over = {}) => { const rows = [mkRow(n, over)]; await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows), log: () => {} }); return rows[0]; };

test("public view of a migrated row: no identity, no staff-only/draft/PII keys, analysis still present", async () => {
  const row = { ...(await migrated(1, { review_status: "approved" })), state: "TX", report_year: 2026, trust_score: 71, published_at: "2026-01-02T00:00:00Z" };
  for (const opts of [{}, { staff: false }]) {
    const v = toLegacyReportView(row, opts);
    const blob = JSON.stringify(v);
    assert.ok(v.analysis && v.analysis_data && v.analysis.summary);
    assert.deepStrictEqual(leaks(v), []);
    for (const k of LEGACY_REPORT_FORBIDDEN_KEYS) assert.ok(!new RegExp('"' + k + '"').test(blob), "forbidden key " + k);
  }
  const staff = toLegacyReportView({ ...row, inspector_grade: "C", fraud_risk: "Low" }, { staff: true });
  assert.strictEqual(staff.analysis.fraudRisk, "Low");
  assert.deepStrictEqual(leaks(staff), []);
});

function mkRes() { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; }
async function withFetch(fn, body) {
  const orig = global.fetch; const calls = [];
  global.fetch = async (url, opts = {}) => { calls.push({ url: String(url), method: opts.method || "GET", body: opts.body && String(opts.body) }); return fn(String(url), opts); };
  try { return { ...(await body()), calls }; } finally { global.fetch = orig; }
}
const okJ = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });

test("yearly aggregates are identical for raw legacy rows and migrated rows", async () => {
  const mk = async (migrate) => {
    const rows = [1, 2, 3].map((n) => mkRow(n, { review_status: "approved", license_no: null, license_hash: "lh-1", report_year: 2025, status: "complete", inspector_grade: "C", trust_score: 70 + n, balance_score: 60, completeness_score: 80, archived_at: null }));
    if (migrate) await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows), log: () => {} });
    return rows;
  };
  const summarise = async (rows) => {
    const r = await withFetch((u, o) => {
      if (u.includes("/rest/v1/inspection_reports")) return okJ(JSON.parse(JSON.stringify(rows)));
      return okJ([], 201);
    }, async () => {
      delete require.cache[require.resolve("../api/yearly")];
      const res = mkRes();
      await require("../api/yearly")({ method: "POST", body: { year: 2025 }, headers: { authorization: "Bearer cron-test" } }, res);
      return { res };
    });
    assert.strictEqual(r.res.code, 200, JSON.stringify(r.res.body));
    const post = r.calls.find((c) => c.method === "POST" && c.url.includes("yearly_summaries"));
    return JSON.parse(post.body).map(({ generated_at, ...x }) => x);
  };
  const a = await summarise(await mk(false)), b = await summarise(await mk(true));
  assert.deepStrictEqual(b, a);
  assert.ok(a[0].major_findings_count > 0 && a[0].bias_flags_count > 0);
});

test("inspector update_scores averages are identical for raw legacy rows and migrated rows", async () => {
  const mk = async (migrate) => { const rows = [1, 2, 3].map((n) => mkRow(n, { license_no: "TX-1" })); if (migrate) await run({ confirm: true, operator: OP, reason: "test_reason" }, { db: makeDb(rows), log: () => {} }); return rows; };
  const avgs = async (rows) => {
    const r = await withFetch((u, o) => {
      if (u.includes("/auth/v1/user")) return okJ({ id: "u-admin", email: "admin.test@example.test" });
      if (u.includes("/rest/v1/profiles")) return okJ([{ role: "admin" }]);
      if (u.includes("/rest/v1/inspection_reports")) return okJ(rows.map((x) => ({ analysis_data: x.analysis_data })));
      return okJ([{ id: "p" }]);
    }, async () => {
      delete require.cache[require.resolve("../api/inspector")];
      const res = mkRes();
      await require("../api/inspector")({ method: "POST", body: { action: "update_scores", licenseNo: "TX-1" }, headers: { authorization: "Bearer admin" } }, res);
      return { res };
    });
    assert.strictEqual(r.res.code, 200, JSON.stringify(r.res.body)); assert.strictEqual(r.res.body.reportCount, 3);
    const patch = r.calls.find((c) => c.method === "PATCH" && c.url.includes("inspector_profiles"));
    const { last_updated, ...x } = JSON.parse(patch.body); return x;
  };
  const a = await avgs(await mk(false)), b = await avgs(await mk(true));
  assert.deepStrictEqual(b, a);
  assert.ok(a.avg_trust_score > 0 && a.avg_grade === "C");
});

test("api get_reports on an approved migrated row: owner view carries the analysis and no identity/excerpt/draft/staff/archive keys", async () => {
  const row = { ...(await migrated(1, { review_status: "approved" })), submitted_by: "user-realtor", status: "complete", state: "TX", report_year: 2026, trust_score: 71, inspector_grade: "C", fraud_risk: "Low", created_at: "2026-01-01T00:00:00Z" };
  const r = await withFetch((u) => {
    if (u.includes("/auth/v1/user")) return okJ({ id: "user-realtor", email: "realtor.test@example.test" });
    if (u.includes("/rest/v1/profiles")) return okJ([{ role: "realtor" }]);
    if (u.includes("inspection_reports")) return okJ([JSON.parse(JSON.stringify(row))]);
    return okJ([]);
  }, async () => {
    delete require.cache[require.resolve("../api/analyze")];
    const res = mkRes();
    await require("../api/analyze")({ method: "POST", body: { mode: "get_reports" }, headers: { authorization: "Bearer valid" } }, res);
    return { res };
  });
  assert.strictEqual(r.res.code, 200, JSON.stringify(r.res.body));
  const rep = r.res.body.reports[0];
  assert.ok(rep && rep.analysis && rep.analysis.summary);
  assert.deepStrictEqual(leaks(r.res.body), []);
  const blob = JSON.stringify(r.res.body);
  for (const k of ["emailBuyer", "emailSeller", "emailRealtor", "fraudRisk", "inspectorGrade", "redFlags", "pii_enc", "analysis_enc", "analysis_archive_enc", "report_text_excerpt"]) assert.ok(!blob.includes('"' + k + '"'), k);
});

// ── Legal items 3 & 4 (A, B, C): archive timestamps, audited decrypts, CLI lows ─────────────────────
const decAudits = (db) => db.calls.filter((c) => c.audit === "analysis_archive_decrypt").map((c) => c.entry);
const KEYS_NEW = ["analysis_archive_enc", "analysis_archived_at", "analysis_archive_handled_at"];

test("C: migrate sets analysis_archived_at when it writes the archive; the timestamp is stored with the archive", async () => {
  const rows = [mkRow(1)]; const db = makeDb(rows);
  const t0 = Date.now();
  await run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: () => {} });
  assert.ok(rows[0].analysis_archive_enc, "archive written");
  const ts = Date.parse(rows[0].analysis_archived_at);
  assert.ok(Number.isFinite(ts) && ts >= t0 - 1000 && ts <= Date.now() + 1000, "analysis_archived_at set at write time");
  const w = db.calls.find((c) => c.keys && c.keys.includes("analysis_archive_enc"));
  assert.ok(w.keys.includes("analysis_archived_at"), "written in the same PATCH as the archive");
});

test("C: 0013 adds analysis_archived_at and analysis_archive_handled_at as timestamptz", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../db/migrations/0013_analysis_archive_enc.sql"), "utf8");
  assert.match(sql, /add column if not exists analysis_archived_at timestamptz/);
  assert.match(sql, /add column if not exists analysis_archive_handled_at timestamptz/);
});

test("C: the archive timestamp columns are stripped from views and listed as forbidden", () => {
  for (const k of KEYS_NEW) assert.ok(LEGACY_REPORT_FORBIDDEN_KEYS.includes(k), "forbidden " + k);
  const { sanitizeReportForViewer } = (() => { try { return require("../server/authz"); } catch (_) { return {}; } })();
  const authzSrc = fs.readFileSync(path.join(__dirname, "../server/authz.js"), "utf8");
  const viewsSrc = fs.readFileSync(path.join(__dirname, "../server/privacy/views.js"), "utf8");
  for (const k of KEYS_NEW) { assert.ok(authzSrc.includes('"' + k + '"')); assert.ok(viewsSrc.includes("delete out." + k)); }
  const row = { ...mkRow(1), analysis_archive_enc: { v: 1 }, analysis_archived_at: "2026-12-01T00:00:00Z", analysis_archive_handled_at: "2026-12-02T00:00:00Z" };
  for (const opts of [{}, { staff: true }]) {
    const blob = JSON.stringify(toLegacyReportView(row, opts));
    for (const k of KEYS_NEW) assert.ok(!blob.includes('"' + k + '"'), "stripped " + k);
  }
  void sanitizeReportForViewer;
});

test("B: every archive decrypt in migrate (resume), verify and approve writes one audit row per report with operator, reason and target", async () => {
  const rows = [mkRow(1), mkRow(2)]; const db = makeDb(rows);
  const logs = [];
  await run({ confirm: false, operator: OP, reason: "dry_check" }, { db, log: (s) => logs.push(s) });
  assert.strictEqual(decAudits(db).length, 0, "no stored archive to decrypt yet (the in-memory round trip reads nothing stored)");
  const db2 = makeDb(rows);
  await run({ confirm: true, operator: OP, reason: "migrate_run" }, { db: db2, log: () => {} });
  const v = decAudits(db2);
  assert.strictEqual(v.length, 2, "one verify read-back decrypt per report");
  for (const a of v) {
    assert.strictEqual(a.meta.operator, OP); assert.strictEqual(a.meta.reason_code, "migrate_run");
    assert.ok(rows.some((r) => r.public_id === a.target_id || r.id === a.target_id));
  }
  const db3 = makeDb(rows);
  await run({ confirm: false, operator: "other.ops", reason: "resume_check" }, { db: db3, log: () => {} });
  assert.ok(decAudits(db3).length >= 2, "re-run reads existing archives: audited");
  for (const a of decAudits(db3)) { assert.strictEqual(a.meta.operator, "other.ops"); assert.strictEqual(a.meta.reason_code, "resume_check"); }
  const db4 = makeDb(rows, { profiles: STAFF });
  await runApprove({ reason: "staff_read", approve: true, operator: OP, reviewedBy: REVIEWER }, { db: db4, log: () => {} });
  const ap = decAudits(db4);
  assert.strictEqual(ap.length, 2, "approve check decrypts each archive once, audited");
  for (const a of ap) { assert.strictEqual(a.meta.operator, OP); assert.strictEqual(a.meta.reason_code, "staff_read"); }
});

test("B: migrate requires --operator and --reason; if the decrypt audit cannot be written nothing is decrypted or written", async () => {
  assert.throws(() => parseArgs(["--confirm"]), /OPERATOR_REQUIRED/);
  assert.throws(() => parseArgs(["--operator", OP]), /REASON_REQUIRED/);
  const rows = await migratedRows(1); const before = JSON.stringify(rows);
  const db = makeDb(rows, { failAudit: true });
  const logs = [];
  await run({ confirm: true, operator: OP, reason: "migrate_run" }, { db, log: (s) => logs.push(s) }).catch(() => {});
  assert.strictEqual(JSON.stringify(rows), before, "fail closed");
  assert.strictEqual(writes(db).length, 0);
  assert.ok(logs.join("\n").includes("failed_archive_audit"));
});

test("B: archive access helper: API callers must be staff (admin or dispute_analyst); reason required; audit before decrypt; audit failure fails closed", async () => {
  const { decryptArchiveAudited } = require("../server/privacy/archiveAccess");
  const id = rid(1);
  const enc = encryptField(JSON.stringify({ kind: "legacy_analysis_archive", analysis_data: { a: 1 } }), aadA(id));
  const seen = []; const audit = async (e) => { seen.push(e); return true; };
  for (const role of ["admin", "dispute_analyst"]) {
    const out = await decryptArchiveAudited({ enc, id, caller: { kind: "api", role, actor: REVIEWER }, reason: "dispute_review", audit });
    assert.deepStrictEqual(out.analysis_data, { a: 1 });
  }
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[0].actor, REVIEWER); assert.strictEqual(seen[0].meta.reason_code, "dispute_review");
  for (const role of ["realtor", "buyer", "inspector", undefined]) {
    await assert.rejects(decryptArchiveAudited({ enc, id, caller: { kind: "api", role, actor: "x" }, reason: "r", audit }), /ARCHIVE_STAFF_ONLY/);
  }
  await assert.rejects(decryptArchiveAudited({ enc, id, caller: { kind: "script", operator: OP }, reason: "", audit }), /ARCHIVE_REASON_REQUIRED/);
  await assert.rejects(decryptArchiveAudited({ enc, id, caller: { kind: "script", operator: "a@b.test" }, reason: "r", audit }), /ARCHIVE_OPERATOR_REQUIRED/);
  await assert.rejects(decryptArchiveAudited({ enc, id, caller: { kind: "user" }, reason: "r", audit }), /ARCHIVE_CALLER_REQUIRED/);
  await assert.rejects(decryptArchiveAudited({ enc, id, caller: { kind: "script", operator: OP }, reason: "r" }), /ARCHIVE_AUDIT_REQUIRED/);
  await assert.rejects(decryptArchiveAudited({ enc, id, caller: { kind: "script", operator: OP }, reason: "r", audit: async () => false }), /ARCHIVE_AUDIT_FAILED/);
  await assert.rejects(decryptArchiveAudited({ enc, id, caller: { kind: "script", operator: OP }, reason: "r", audit: async () => { throw new Error("db"); } }), /ARCHIVE_AUDIT_FAILED/);
  assert.strictEqual(seen.length, 2, "rejected callers never reach the audit or decrypt");
});

test("no code outside the audited helper decrypts analysis_archive_enc", () => {
  const files = [];
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.(js|mjs|cjs)$/.test(n)) files.push(p); } };
  for (const d of ["api", "server", "scripts"]) walk(path.join(__dirname, "..", d));
  const offenders = [];
  for (const f of files) {
    if (f.endsWith("server/privacy/archiveAccess.js")) continue;
    const src = fs.readFileSync(f, "utf8");
    for (const line of src.split("\n")) {
      if (/analysis_archive_enc/.test(line) && /decryptField\s*\(/.test(line)) offenders.push(path.basename(f));
      if (/decryptField\s*\([^)]*analysis_archive/.test(line) && !/round/i.test(line)) offenders.push(path.basename(f));
    }
  }
  assert.deepStrictEqual([...new Set(offenders)], []);
});

test("lows: operator labels reject email shapes; '--operator --confirm' is a missing value, not a swallowed flag", () => {
  assert.throws(() => parseArgs(["--operator", "ops@example.test", "--reason", "r"]), /OPERATOR_INVALID/);
  assert.throws(() => parseArgs(["--operator", OP, "--reason", "a@b"]), /REASON_INVALID/);
  assert.throws(() => parseArgs(["--operator", "--confirm"]), /MISSING_VALUE_FOR_OPERATOR/);
  assert.throws(() => parseArgs(["--operator", OP, "--reason", "--confirm"]), /MISSING_VALUE_FOR_REASON/);
  assert.strictEqual(parseArgs(["--operator", OP, "--reason", "r", "--confirm"]).confirm, true);
  const { LABEL_RX } = require("../server/privacy/archiveAccess");
  assert.ok(!LABEL_RX.test("ops@example.test"));
});

test("C: verify fails (and analysis_data is left untouched) if the archive write did not store analysis_archived_at", async () => {
  const rows = [mkRow(1)]; const before = JSON.stringify(rows[0].analysis_data); const excerpt = rows[0].report_text_excerpt;
  const db = makeDb(rows, { dropArchivedAt: true }); const logs = [];
  const S = await run({ confirm: true, operator: OP, reason: "test_reason" }, { db, log: (x) => logs.push(x) });
  assert.ok(rows[0].analysis_archive_enc, "archive itself was written");
  assert.ok(!rows[0].analysis_archived_at);
  assert.strictEqual(JSON.stringify(rows[0].analysis_data), before, "verify stopped before publishing");
  assert.strictEqual(rows[0].report_text_excerpt, excerpt);
  assert.strictEqual(S.migrated || 0, 0);
  assert.ok(logs.join("\n").includes("failed_archive_verify"), logs.join("\n").slice(0, 300));
  assert.ok(!db.calls.some((c) => c.keys && c.keys.includes("analysis_data")), "no publish write");
});
