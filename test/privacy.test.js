// Synthetic data only. Run: node --test test/
const test = require("node:test");
const assert = require("node:assert");
const { scan, redact, scanDeep, assertPublishable } = require("../server/privacy/redact");
const { toPublicReport, toPublicInspector, toPublicAnalysis, PUBLIC_REPORT_FIELDS } = require("../server/privacy/allowlist");

test("redact removes emails, phones, street addresses, labeled names", () => {
  const raw = "Client: Jane Q Example, 123 Main Street, call (555) 010-0199 or jane@example.test. Prepared for: Someone Else";
  const out = redact(raw);
  assert.deepStrictEqual(scan(out), []);
  assert.ok(!/Jane|Example|Main Street|555|jane@/i.test(out));
});

test("publish gate fails closed", () => {
  assert.throws(() => assertPublishable({ summary: "Contact bob@example.test" }), /PII gate/);
  assert.doesNotThrow(() => assertPublishable({ summary: "Roof shows normal wear for age." }));
});

test("report serializer drops every non-allowlisted field", () => {
  const row = { id: "1", public_id: "rpt_x", state: "TX", trust_score: 80, buyer_email: "x@example.test", property_address: "1 A St",
    report_text_excerpt: "raw", submitted_by: "uuid", analysis_data: {}, report_photos: [] };
  const out = toPublicReport(row);
  // Legal ruling: trust_score is staff-only, so the subscriber serializer drops it (staff keeps it).
  assert.deepStrictEqual(Object.keys(out).sort(), ["public_id", "state"]);
  assert.strictEqual(toPublicReport(row, { staff: true }).trust_score, 80);
  for (const k of Object.keys(out)) assert.ok(PUBLIC_REPORT_FIELDS.includes(k));
});

test("inspector serializer hides contact fields; analysis hides party emails", () => {
  const i = toPublicInspector({ public_id: "insp_x", license_no: "123", display_name: "Sample Inspector A", company_name: "c", city: "c", email: "a@example.test", phone: "5550100", bio: "b", stripe_session_id: "cs_1", avg_grade: "B", avg_trust_score: 91, report_count: 4 });
  assert.strictEqual(i, null);
  const a = toPublicAnalysis({ trustScore: 70, emailBuyer: "text", emailSeller: "t", emailRealtor: "t" });
  assert.deepStrictEqual(Object.keys(a), []);
  assert.deepStrictEqual(Object.keys(toPublicAnalysis({ trustScore: 70 }, { staff: true })), ["trustScore"]);
  assert.deepStrictEqual(scanDeep({ a }), []);
});

test("envelope encryption round-trips, binds AAD, fails closed without key", () => {
  const crypto = require("crypto");
  delete require.cache[require.resolve("../server/privacy/crypto")];
  const c = require("../server/privacy/crypto");
  assert.throws(() => c.encryptField("x"), /not configured/);
  for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) process.env[k] = crypto.randomBytes(32).toString("base64");
  const e = c.encryptField("synthetic secret", "report:1");
  assert.ok(!JSON.stringify(e).includes("synthetic"));
  assert.strictEqual(c.decryptField(e, "report:1"), "synthetic secret");
  assert.throws(() => c.decryptField(e, "report:2"));
  assert.match(c.publicId("rpt", "uuid-1"), /^rpt_[A-Za-z0-9_-]{22}$/);
  assert.strictEqual(c.blindIndex(" ABC "), c.blindIndex("abc"));
});

test("LLM prep refuses/cleans PII; logger drops unknown fields", () => {
  const { prepareForLLM } = require("../server/privacy/llm");
  assert.ok(!/@/.test(prepareForLLM("mail me at a@example.test about the roof")));
  const { safeLog } = require("../server/privacy/log");
  let line = ""; const orig = console.log; console.log = (s) => (line = s);
  safeLog("info", "hello a@example.test", { route: "/api/x", email: "a@example.test", body: "secret" }); console.log = orig;
  assert.ok(!/example\.test|secret/.test(line) && /\/api\/x/.test(line));
});

test("toLegacyReportView drops forbidden keys and coarsens address", () => {
  const {
    toLegacyReportView, LEGACY_REPORT_FORBIDDEN_KEYS, toPublicAnalysis,
  } = require("../server/privacy/allowlist");
  const row = {
    id: "uuid-1",
    inspector_name: "Real Name Should Not Leak",
    company_name: "Acme Inspect",
    license_no: "HI-99999",
    property_address: "100 Example St, Testville, TX 00000",
    buyer_email: "buyer@example.test",
    seller_email: "seller@example.test",
    realtor_email: "agent@example.test",
    report_text_excerpt: "Client: someone, raw text",
    report_photos: [{ path: "x" }],
    submitted_by: "user-1",
    report_year: 2026,
    year_built: 1994,
    trust_score: 91,
    inspector_grade: "F",
    fraud_risk: "High",
    analysis_data: {
      trustScore: 91, summary: "Synthetic summary.", fraudRisk: "High", inspectorGrade: "F", redFlags: ["synthetic"],
      emailBuyer: "please do not ship", emailSeller: "no", emailRealtor: "no",
      dealBreakers: [{ item: "Roof", severity: "critical", extra: "drop" }],
    },
  };
  const out = toLegacyReportView(row);
  assert.strictEqual(out.state, "TX");
  // Fail closed: no city/ZIP3 without k>=10 and population > 20,000.
  assert.ok(!("city" in out) && !("zip3" in out));
  assert.strictEqual(out.inspection_year, 2026);
  // Legal ruling: 0-100 sub-scores are staff-only; non-staff legacy view omits them, staff view keeps them.
  assert.ok(!("trust_score" in out));
  assert.strictEqual(toLegacyReportView(row, { staff: true }).trust_score, 91);
  assert.strictEqual(out.year_built_decade, "1990s");
  assert.ok(!("inspector_public_id" in out));
  assert.ok(!("year_built" in out));
  assert.ok(!("property_address" in out) && !String(JSON.stringify(out)).includes("Example St"));
  assert.ok(!JSON.stringify(out).includes("Real Name"));
  assert.ok(!JSON.stringify(out).includes("example.test"));
  assert.ok(!JSON.stringify(out).includes("HI-99999"));
  assert.ok(!JSON.stringify(out).includes("please do not ship"));
  const keys = [...Object.keys(out), ...Object.keys(out.analysis || {})];
  for (const k of LEGACY_REPORT_FORBIDDEN_KEYS) assert.ok(!keys.includes(k), k);
  assert.deepStrictEqual(out.analysis.dealBreakers[0], { item: "Roof", severity: "critical" });
  assert.ok(!("emailBuyer" in out.analysis));
});

test("email redaction is linear-time on long adversarial input (B4)", () => {
  const { redact, scan, MAX_TEXT } = require("../server/privacy/redact");
  assert.strictEqual(MAX_TEXT, 100000);
  const inputs = [
    "a".repeat(100000),
    "a@".repeat(50000),
    "@".repeat(100000),
    "aaaa@" + "a.".repeat(20000),
    "user@example.test " + "a".repeat(90000),
  ];
  // Wall-clock limits are flaky on a loaded machine, so: (1) take the fastest of 3 runs, (2) use a generous
  // absolute ceiling, and (3) check scaling: quadratic behaviour makes 4x the input take ~16x the time, while
  // linear takes ~4x. The scaling check is machine-speed independent.
  const timeIt = (fn) => { let best = Infinity; for (let i = 0; i < 3; i++) { const t0 = process.hrtime.bigint(); fn(); best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6); } return best; };
  for (const s of inputs) {
    const ms = timeIt(() => { redact(s); scan(s); });
    assert.ok(ms < 2000, `adversarial input took ${ms.toFixed(1)}ms (limit 2000)`);
    const half = s.slice(0, Math.floor(s.length / 4));
    const small = Math.max(timeIt(() => { redact(half); scan(half); }), 2); // floor avoids noise on sub-ms runs
    const ratio = ms / small;
    assert.ok(ratio < 10, `4x input took ${ratio.toFixed(1)}x the time (limit 10x; linear ~4x, quadratic ~16x)`);
  }
  assert.ok(redact("contact jane@example.test today").includes("[EMAIL REMOVED]"));
});

test("coarsenLocation emits city or ZIP3 only when k >= 10 and population is more than 20,000", () => {
  const { coarsenLocation, LOCATION_K_MIN, LOCATION_POP_MIN } = require("../server/privacy/allowlist");
  assert.strictEqual(LOCATION_K_MIN, 10);
  assert.strictEqual(LOCATION_POP_MIN, 20000);
  const base = { state: "TX", city: "Testville", zip3: "000", county: "Example County" };

  // No opts / no population: fail closed to state only (no county without k either).
  const closed = coarsenLocation(base, {});
  assert.deepStrictEqual(closed, { state: "TX" });
  assert.ok(!("zip5" in closed));

  // k met but population missing => still no city/ZIP3
  const noPop = coarsenLocation(base, { groupSize: 10, countyGroupSize: 10 });
  assert.strictEqual(noPop.state, "TX");
  assert.strictEqual(noPop.county, "Example County");
  assert.ok(!("city" in noPop) && !("zip3" in noPop));

  // population exactly 20,000 is not "more than" 20,000
  const eqPop = coarsenLocation(base, { groupSize: 10, cityPopulation: 20000, zip3Population: 20000 });
  assert.ok(!("city" in eqPop) && !("zip3" in eqPop));

  // k too small even with large population
  const smallK = coarsenLocation(base, { groupSize: 9, cityPopulation: 50000, zip3Population: 50000 });
  assert.ok(!("city" in smallK) && !("zip3" in smallK));

  const open = coarsenLocation(base, { groupSize: 10, cityPopulation: 20001, zip3Population: 20001 });
  assert.strictEqual(open.city, "Testville");
  assert.strictEqual(open.zip3, "000");
  assert.strictEqual(open.state, "TX");

  // never ZIP5 even if provided
  const z5 = coarsenLocation({ ...base, zip5: "00000", zip: "00000" }, { groupSize: 100, cityPopulation: 999999, zip3Population: 999999 });
  assert.ok(!("zip5" in z5) && !("zip" in z5));
});

test("toLegacyReportView emits city/ZIP3 when thresholds are passed and never inspector identity", () => {
  const { toLegacyReportView } = require("../server/privacy/allowlist");
  const row = {
    inspector_name: "Sample Inspector A", license_no: "SEED-INSP-0001", inspector_public_id: "insp_x",
    property_address: "100 Example St, Testville, TX 00000", report_year: 2026, year_built: 1994, trust_score: 80,
  };
  const open = toLegacyReportView(row, { groupSize: 12, cityPopulation: 50000, zip3Population: 50000 });
  assert.strictEqual(open.city, "Testville");
  assert.strictEqual(open.zip3, "000");
  assert.strictEqual(open.year_built_decade, "1990s");
  assert.ok(!("year_built" in open) && !("inspector_public_id" in open));
  assert.ok(!JSON.stringify(open).includes("Sample Inspector"));
});

test("toPublicReportList is empty (no per-report public pages at launch)", () => {
  const { toPublicReportList } = require("../server/privacy/allowlist");
  assert.deepStrictEqual(toPublicReportList([{ public_id: "rpt_x", state: "TX" }]), []);
});

test("legal ruling: subscriber/public/teaser views never carry fraud risk, grades or red flags", () => {
  const { toLegacyReportView, toTeaser, toPublicReport, toPublicAnalysis, SUBSCRIBER_REPORT_FIELDS, TEASER_FIELDS, ANALYSIS_FIELDS, STAFF_ONLY_KEYS } = require("../server/privacy/allowlist");
  for (const k of ["fraud_risk", "inspector_grade", "fraudRisk", "inspectorGrade", "redFlags"]) {
    assert.ok(STAFF_ONLY_KEYS.includes(k), k);
    assert.ok(!SUBSCRIBER_REPORT_FIELDS.includes(k) && !TEASER_FIELDS.includes(k) && !ANALYSIS_FIELDS.includes(k), k);
  }
  const row = { report_year: 2026, property_address: "1 Example Way, Testville, TX 00000", trust_score: 40, inspector_grade: "F", fraud_risk: "High",
    analysis_data: { trustScore: 40, fraudRisk: "High", inspectorGrade: "F", redFlags: ["synthetic"], summary: "Synthetic." } };
  for (const out of [toLegacyReportView(row), toTeaser(row), toPublicReport({ ...row, fraud_risk: "High", inspector_grade: "F" }), { analysis: toPublicAnalysis(row.analysis_data) }]) {
    const json = JSON.stringify(out);
    for (const k of STAFF_ONLY_KEYS) assert.ok(!json.includes(`"${k}"`), k);
    assert.ok(!json.includes('"High"') && !json.includes('"F"'));
  }
});
