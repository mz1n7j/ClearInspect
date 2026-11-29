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
  assert.deepStrictEqual(Object.keys(out).sort(), ["public_id", "state", "trust_score"]);
  for (const k of Object.keys(out)) assert.ok(PUBLIC_REPORT_FIELDS.includes(k));
});

test("inspector serializer hides contact fields; analysis hides party emails", () => {
  const i = toPublicInspector({ public_id: "insp_x", license_no: "123", display_name: "Sample Inspector A", company_name: "c", city: "c", email: "a@example.test", phone: "5550100", bio: "b", stripe_session_id: "cs_1", avg_grade: "B" });
  assert.deepStrictEqual(Object.keys(i).sort(), ["avg_grade", "public_id"]);
  const a = toPublicAnalysis({ trustScore: 70, emailBuyer: "text", emailSeller: "t", emailRealtor: "t" });
  assert.deepStrictEqual(Object.keys(a), ["trustScore"]);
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
    trust_score: 91,
    inspector_grade: "A",
    analysis_data: {
      trustScore: 91, summary: "Synthetic summary.",
      emailBuyer: "please do not ship", emailSeller: "no", emailRealtor: "no",
      dealBreakers: [{ item: "Roof", severity: "critical", extra: "drop" }],
    },
  };
  const out = toLegacyReportView(row);
  assert.strictEqual(out.state, "TX");
  assert.strictEqual(out.city, "Testville");
  assert.strictEqual(out.zip3, "000");
  assert.strictEqual(out.inspection_year, 2026);
  assert.strictEqual(out.trust_score, 91);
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
  for (const s of inputs) {
    const t0 = process.hrtime.bigint();
    redact(s); scan(s);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 250, `adversarial input took ${ms.toFixed(1)}ms (limit 250)`);
  }
  assert.ok(redact("contact jane@example.test today").includes("[EMAIL REMOVED]"));
});
