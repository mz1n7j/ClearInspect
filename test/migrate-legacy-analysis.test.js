// scripts/migrate-legacy-analysis.js: archive raw legacy analysis_data + excerpt into analysis_enc, verify, then publish the
// redacted form. Synthetic fixtures only; Supabase is an in-memory stub. Never prints values.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.PUBLIC_ID_HMAC_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.BLIND_INDEX_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.CRON_SECRET = "cron-test";
const { encryptField, decryptField } = require("../server/privacy/crypto");
const { assertPublishable } = require("../server/privacy/redact");
const { toLegacyReportView, toPublicAnalysis, LEGACY_REPORT_FORBIDDEN_KEYS } = require("../server/privacy/allowlist");
const { parseArgs, run, ARCHIVE_KIND } = require("../scripts/migrate-legacy-analysis");

const aadP = (id) => "inspection_reports:" + id + ":pii";
const aadA = (id) => "inspection_reports:" + id + ":analysis";
const NAME = "Quillon Fernsby", CO = "Fernsby Quillon Inspections LLC", LIC = "TX-99017";
const ADDR = "742 Evergreen Terrace, Springfield, TX 78701", BUYER = "marla.tennant@example.test";
const IDENTITY_STRINGS = [NAME, "Fernsby", "Quillon", LIC, "742 Evergreen", BUYER, "marla.tennant", "Tennant"];
const rid = (n) => "11111111-0000-4000-8000-00000000000" + n;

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
const mkRow = (n, over = {}) => ({
  id: rid(n), review_status: "approved", legal_hold: false,
  pii_enc: encryptField(JSON.stringify({ inspectorName: NAME, companyName: CO, licenseNo: LIC, propertyAddress: ADDR, buyerEmail: BUYER }), aadP(rid(n))),
  analysis_data: rawAnalysis(n), analysis_enc: null,
  report_text_excerpt: "Raw excerpt: " + NAME + " inspected " + ADDR + " for " + BUYER + ".",
  inspector_name: null, company_name: null, license_no: null, property_address: null, buyer_email: null, seller_email: null, realtor_email: null,
  ...over,
});

function makeDb(rows, opt = {}) {
  const calls = [];
  const clone = (x) => JSON.parse(JSON.stringify(x));
  return {
    rows, calls,
    async all() { return clone(rows); },
    async one(id) { const r = rows.find((x) => x.id === id); return r ? clone(r) : null; },
    async patch(id, patch, guard = "") {
      calls.push({ id, keys: Object.keys(patch), guard });
      const isArchive = "analysis_enc" in patch;
      if (isArchive && opt.failArchiveWrite) return 0;
      if (!isArchive && opt.failPublish) return 0;
      const q = new URLSearchParams(guard.replace(/^&/, ""));
      const r = rows.find((x) => x.id === id);
      if (!r) return 0;
      const enc = q.get("analysis_enc");
      if (enc === "is.null" && r.analysis_enc !== null) return 0;
      if (enc === "not.is.null" && r.analysis_enc === null) return 0;
      if (q.get("legal_hold") === "eq.false" && r.legal_hold !== false) return 0;
      if (q.get("review_status") === "eq.approved" && r.review_status !== "approved") return 0;
      if (isArchive && opt.corruptArchive) { Object.assign(r, { ...patch, analysis_enc: encryptField(JSON.stringify({ kind: ARCHIVE_KIND, analysis_data: {}, report_text_excerpt: null }), aadA(id)) }); return 1; }
      Object.assign(r, clone(patch));
      return 1;
    },
  };
}
const leaks = (v) => IDENTITY_STRINGS.filter((s) => JSON.stringify(v).toLowerCase().includes(s.toLowerCase()));

test("parseArgs: dry run is the default, --confirm is required to write, unknown args are rejected", () => {
  assert.strictEqual(parseArgs([]).confirm, false);
  assert.strictEqual(parseArgs(["--confirm"]).confirm, true);
  assert.throws(() => parseArgs(["--execute"]), /UNKNOWN_ARGUMENT/);
});

test("dry run: counts only, simulates archive + gate, writes nothing, prints no PII", async () => {
  const db = makeDb([mkRow(1), mkRow(2)]); const out = [];
  const S = await run(parseArgs([]), { db, log: (s) => out.push(s) });
  assert.strictEqual(S.mode, "dry-run");
  assert.strictEqual(S.scanned, 2); assert.strictEqual(S.would_migrate, 2); assert.strictEqual(S.migrated, 0);
  assert.strictEqual(S.excerpts_to_null, 2); assert.strictEqual(S.failures, 0);
  assert.strictEqual(db.calls.length, 0, "no PATCH in dry run");
  assert.ok(db.rows[0].analysis_data.summary.includes(NAME), "row untouched");
  assert.deepStrictEqual(leaks(out.join("")), []);
  assert.deepStrictEqual(Object.keys(JSON.parse(out[0])).filter((k) => typeof JSON.parse(out[0])[k] !== "number" && k !== "mode"), []);
});

test("confirm: archives raw data in analysis_enc (right AAD), publishes the redacted form, nulls the excerpt", async () => {
  const rows = [mkRow(1)]; const raw0 = JSON.parse(JSON.stringify(rows[0].analysis_data)); const ex0 = rows[0].report_text_excerpt;
  const db = makeDb(rows);
  const S = await run({ confirm: true }, { db, log: () => {} });
  assert.strictEqual(S.migrated, 1); assert.strictEqual(S.excerpts_nulled, 1); assert.strictEqual(S.failures, 0);
  const r = rows[0];
  // archive
  const arch = JSON.parse(decryptField(r.analysis_enc, aadA(r.id)));
  assert.strictEqual(arch.kind, ARCHIVE_KIND);
  assert.deepStrictEqual(arch.analysis_data, raw0);
  assert.strictEqual(arch.report_text_excerpt, ex0);
  assert.throws(() => decryptField(r.analysis_enc, aadA(rid(9))), "bound to the row id");
  assert.ok(!JSON.stringify(r.analysis_enc).includes("Fernsby"), "ciphertext only");
  // published form
  assert.strictEqual(r.report_text_excerpt, null);
  assert.deepStrictEqual(leaks(r.analysis_data), []);
  assert.doesNotThrow(() => assertPublishable(r.analysis_data, [NAME, CO, LIC, ADDR, BUYER]));
  assert.strictEqual(r.analysis_data.recommendation, "Negotiate repairs.");
  assert.strictEqual(r.analysis_data.dealBreakers.length, 1);
  // patch order: archive first, then publish
  assert.deepStrictEqual(db.calls.map((c) => c.keys.join()), ["analysis_enc", "report_text_excerpt,analysis_data"]);
  assert.match(db.calls[0].guard, /analysis_enc=is\.null/);
  assert.match(db.calls[1].guard, /analysis_enc=not\.is\.null/);
});

test("staff decision: stored form keeps the staff keys and party-email drafts (redacted) because the app reads them from analysis_data", async () => {
  const rows = [mkRow(1)]; await run({ confirm: true }, { db: makeDb(rows), log: () => {} });
  const a = rows[0].analysis_data;
  for (const k of ["fraudRisk", "inspectorGrade", "redFlags", "trustScore", "emailBuyer", "emailSeller", "emailRealtor"]) assert.ok(k in a, k);
  assert.ok(String(a.emailBuyer).length > 10);
  const staff = toPublicAnalysis(a, { staff: true }), pub = toPublicAnalysis(a, {});
  assert.strictEqual(staff.fraudRisk, "Low"); assert.strictEqual(staff.inspectorGrade, "C");
  for (const k of ["fraudRisk", "inspectorGrade", "redFlags", "emailBuyer", "emailSeller", "emailRealtor"]) assert.ok(!(k in pub), "non-staff never sees " + k);
});

test("idempotent: a second confirm run finds everything already migrated and writes nothing", async () => {
  const rows = [mkRow(1), mkRow(2)]; await run({ confirm: true }, { db: makeDb(rows), log: () => {} });
  const db2 = makeDb(rows);
  const S = await run({ confirm: true }, { db: db2, log: () => {} });
  assert.strictEqual(S.already_migrated, 2); assert.strictEqual(S.migrated, 0); assert.strictEqual(S.failures, 0);
  assert.strictEqual(db2.calls.length, 0);
});

test("fail closed: archive write fails -> analysis_data and excerpt untouched, no publish attempted", async () => {
  const rows = [mkRow(1)]; const before = JSON.stringify(rows[0]);
  const db = makeDb(rows, { failArchiveWrite: true });
  const S = await run({ confirm: true }, { db, log: () => {} });
  assert.strictEqual(S.failed_archive_write, 1); assert.strictEqual(S.migrated, 0); assert.strictEqual(S.failures, 1);
  assert.strictEqual(JSON.stringify(rows[0]), before);
  assert.ok(db.calls.every((c) => c.keys.includes("analysis_enc")), "never reached publish");
});

test("fail closed: archive that does not verify (wrong content stored) -> plaintext is NOT replaced", async () => {
  const rows = [mkRow(1)]; const raw = JSON.stringify(rows[0].analysis_data); const ex = rows[0].report_text_excerpt;
  const db = makeDb(rows, { corruptArchive: true });
  const S = await run({ confirm: true }, { db, log: () => {} });
  assert.strictEqual(S.failed_archive_verify, 1); assert.strictEqual(S.migrated, 0);
  assert.strictEqual(JSON.stringify(rows[0].analysis_data), raw);
  assert.strictEqual(rows[0].report_text_excerpt, ex);
  assert.ok(db.calls.every((c) => c.keys.includes("analysis_enc")), "no publish patch");
});

test("fail closed: PII gate failure -> nothing written (dry run and confirm both count it)", async () => {
  const gate = () => { const e = new Error("blocked"); e.code = "PII_GATE_BLOCKED"; throw e; };
  for (const confirm of [false, true]) {
    const rows = [mkRow(1)]; const before = JSON.stringify(rows[0]);
    const db = makeDb(rows);
    const S = await run({ confirm }, { db, gate, log: () => {} });
    assert.strictEqual(S.failed_gate, 1); assert.strictEqual(S.migrated, 0); assert.strictEqual(S.would_migrate, 0);
    assert.strictEqual(db.calls.length, 0); assert.strictEqual(JSON.stringify(rows[0]), before);
  }
});

test("publish write fails after a verified archive -> raw stays, row resumes cleanly on the next run", async () => {
  const rows = [mkRow(1)];
  const S1 = await run({ confirm: true }, { db: makeDb(rows, { failPublish: true }), log: () => {} });
  assert.strictEqual(S1.failed_publish_write, 1);
  assert.ok(rows[0].analysis_enc && rows[0].analysis_data.summary.includes(NAME), "archived, not yet published");
  const S2 = await run({ confirm: true }, { db: makeDb(rows), log: () => {} });
  assert.strictEqual(S2.resumed, 1); assert.strictEqual(S2.migrated, 1); assert.strictEqual(S2.failures, 0);
  assert.deepStrictEqual(leaks(rows[0].analysis_data), []); assert.strictEqual(rows[0].report_text_excerpt, null);
});

test("skips (fail closed): legal hold, not approved, unreadable vault, no identity, foreign analysis_enc, archive drift", async () => {
  const noId = mkRow(5, { pii_enc: encryptField("{}", aadP(rid(5))) });
  const foreign = mkRow(6, { analysis_enc: encryptField(JSON.stringify({ summary: "pending analysis" }), aadA(rid(6))) });
  const drift = mkRow(7); // archived earlier, then analysis_data changed by someone else
  const tmp = [drift]; await run({ confirm: true }, { db: makeDb(tmp, { failPublish: true }), log: () => {} });
  drift.analysis_data = { ...drift.analysis_data, summary: "edited after archive" };
  const rows = [mkRow(1, { legal_hold: true }), mkRow(2, { review_status: "pending" }), mkRow(3, { pii_enc: { v: 1, ct: "AA", iv: "AA", tag: "AA", wdek: "AA", wiv: "AA", wtag: "AA" } }), noId, foreign, drift,
    mkRow(8, { analysis_data: null, report_text_excerpt: null })];
  const snapshot = JSON.stringify(rows);
  const db = makeDb(rows);
  const S = await run({ confirm: true }, { db, log: () => {} });
  assert.strictEqual(S.skipped_legal_hold, 1); assert.strictEqual(S.skipped_not_approved, 1); assert.strictEqual(S.skipped_vault_undecryptable, 1);
  assert.strictEqual(S.skipped_no_identity, 1); assert.strictEqual(S.skipped_other_encrypted_analysis, 1); assert.strictEqual(S.skipped_archive_mismatch, 1);
  assert.strictEqual(S.skipped_nothing_to_migrate, 1); assert.strictEqual(S.migrated, 0); assert.strictEqual(S.failures, 0);
  assert.strictEqual(db.calls.length, 0); assert.strictEqual(JSON.stringify(rows), snapshot);
});

test("legacy plaintext identity columns still on the row also feed redaction (vault first, then columns)", async () => {
  const rows = [mkRow(1, { pii_enc: encryptField(JSON.stringify({ inspectorName: NAME }), aadP(rid(1))), company_name: CO, license_no: LIC, property_address: ADDR, buyer_email: BUYER })];
  const S = await run({ confirm: true }, { db: makeDb(rows), log: () => {} });
  assert.strictEqual(S.migrated, 1); assert.deepStrictEqual(leaks(rows[0].analysis_data), []);
});

test("config errors: missing PII_KEK_B64 or Supabase env fails before any read", async () => {
  const db = makeDb([mkRow(1)]); let called = false; db.all = async () => { called = true; return []; };
  const kek = process.env.PII_KEK_B64; delete process.env.PII_KEK_B64;
  try { await assert.rejects(run({ confirm: true }, { db, log: () => {} }), /PII_KEK_B64_NOT_CONFIGURED/); } finally { process.env.PII_KEK_B64 = kek; }
  assert.strictEqual(called, false);
  const url = process.env.SUPABASE_URL; delete process.env.SUPABASE_URL;
  await assert.rejects(run({ confirm: false }, { log: () => {} }), /SUPABASE_NOT_CONFIGURED/);
  process.env.SUPABASE_URL = url;
});

// ── downstream: migrated rows still work for public views and aggregates ─────────────────────────────────────
const migrated = async (n) => { const rows = [mkRow(n)]; await run({ confirm: true }, { db: makeDb(rows), log: () => {} }); return rows[0]; };

test("public view of a migrated row: no identity, no staff-only/draft/PII keys, analysis still present", async () => {
  const row = { ...(await migrated(1)), public_id: "rpt_TestPublicId0000000001", state: "TX", report_year: 2026, trust_score: 71, published_at: "2026-01-02T00:00:00Z" };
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
    const rows = [1, 2, 3].map((n) => mkRow(n, { license_no: null, license_hash: "lh-1", report_year: 2025, status: "complete", inspector_grade: "C", trust_score: 70 + n, balance_score: 60, completeness_score: 80, archived_at: null }));
    if (migrate) await run({ confirm: true }, { db: makeDb(rows), log: () => {} });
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
  const mk = async (migrate) => { const rows = [1, 2, 3].map((n) => mkRow(n, { license_no: "TX-1" })); if (migrate) await run({ confirm: true }, { db: makeDb(rows), log: () => {} }); return rows; };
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

test("api get_reports on a migrated row: owner view carries the analysis and no identity/excerpt/draft/staff keys", async () => {
  const row = { ...(await migrated(1)), public_id: "rpt_TestPublicId0000000001", submitted_by: "user-realtor", status: "complete", state: "TX", report_year: 2026, trust_score: 71, inspector_grade: "C", fraud_risk: "Low", created_at: "2026-01-01T00:00:00Z" };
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
  for (const k of ["emailBuyer", "emailSeller", "emailRealtor", "fraudRisk", "inspectorGrade", "redFlags", "pii_enc", "analysis_enc", "report_text_excerpt"]) assert.ok(!blob.includes('"' + k + '"'), k);
});
