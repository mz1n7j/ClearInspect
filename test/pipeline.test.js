// Ingest -> quarantine -> human review -> publish pipeline, k-gate, AI flag, CORS, errors, redaction.
// Synthetic canary data only (example.test, 555-01xx, "Canary" markers). All network is stubbed.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

const CANARY = /CANARY|Canaryville|4821 Canary|99991|canary\.|78701|555-?0142|Dana|Pat |Canaryco/;
const ROLES = { "t-admin": ["u-admin", "admin.test@example.test", "admin"], "t-realtor": ["u-realtor", "realtor.test@example.test", "realtor"],
  "t-buyer": ["u-buyer", "buyer.test@example.test", "buyer"], "t-insp": ["u-insp", "inspector.test@example.test", "inspector"], "t-invited": ["u-inv", "invited.test@example.test", "buyer"] };
const bear = (t) => ({ authorization: `Bearer ${t}` });

const MODEL_OUTPUT = {
  trustScore: 81, balanceScore: 55, completenessScore: 72, technicalScore: 70, objectivityScore: 68, inspectorGrade: "B", fraudRisk: "High",
  summary: "Roof is aged. Inspected by Pat CANARYNARRATIVE of Canaryco Sample. Call 555-0142 or visit 4821 Canary Lane.",
  dealBreakers: [{ item: "Roof leak at 4821 Canary Lane", severity: "critical", recommendation: "Call Pat CANARYNARRATIVE" }],
  notableIssues: [{ item: "GFCI missing in kitchen", severity: "moderate", recommendation: "Have an electrician add GFCI." }],
  minorObservations: [], strengths: ["Good work by CANARYNARRATIVE"], concerns: [], biasIndicators: [], redFlags: ["CANARYFLAG"],
  recommendation: "Contact 512-555-0142", emailBuyer: "Hi Dana CANARYBUYER", emailSeller: "x", emailRealtor: "y",
};

let db;
function reset() {
  db = { reports: [], audit: [], calls: [], llm: [], emails: [], shares: [] };
}
const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => (j === undefined ? "" : JSON.stringify(j)) });
global.fetch = async (url, opts = {}) => {
  const u = decodeURIComponent(String(url)); const m = opts.method || "GET"; const body = opts.body ? JSON.parse(opts.body) : undefined;
  db.calls.push({ u, m, body: opts.body ? String(opts.body) : "" });
  const hdr = opts.headers || {};
  if (u.includes("/auth/v1/user")) { const t = String(hdr.Authorization || "").replace("Bearer ", ""); const r = ROLES[t]; return r ? ok({ id: r[0], email: r[1], email_confirmed_at: "2026-01-01T00:00:00Z" }) : ok({ msg: "bad" }, 401); }
  let mm = u.match(/profiles\?id=eq\.([^&]+)/);
  if (mm && m === "GET") { const r = Object.values(ROLES).find((x) => x[0] === mm[1]); return ok(r ? [{ id: r[0], role: r[2], subscription_status: "free_beta", inspection_count: 0 }] : []); }
  if (u.includes("/rest/v1/profiles") && m === "PATCH") return ok([{}]);
  if (u.includes("/rest/v1/audit_log") && m === "POST") { db.audit.push(body); return ok(undefined, 201); }
  if (u.includes("api.anthropic.com")) { db.llm.push(String(opts.body)); return ok({ content: [{ type: "text", text: JSON.stringify(MODEL_OUTPUT) }] }); }
  if (u.includes("api.resend.com")) { db.emails.push(body); return ok({ id: "em1" }); }
  if (u.includes("/rest/v1/report_shares") && m === "GET") return ok(db.shares);
  if (u.includes("/rest/v1/report_shares")) return ok(undefined, 201);
  if (u.includes("/rest/v1/email_sends")) return ok([{}]);
  if (u.includes("/rest/v1/inspection_reports")) {
    if (m === "POST") { db.reports.push({ ...body }); return ok([body], 201); }
    const byPid = u.match(/public_id=eq\.([^&]+)/), byId = u.match(/[?&]id=eq\.([^&]+)/);
    let rows = db.reports;
    if (byPid) rows = rows.filter((r) => r.public_id === byPid[1]);
    else if (byId) rows = rows.filter((r) => r.id === byId[1]);
    if (m === "PATCH") { rows.forEach((r) => Object.assign(r, body)); return ok(rows.length ? rows : []); }
    if (/review_status=eq\.approved/.test(u)) rows = rows.filter((r) => r.review_status === "approved");
    if (/review_status=eq\.pending/.test(u)) rows = rows.filter((r) => r.review_status === "pending");
    const or = u.match(/or=\(submitted_by\.eq\.([^,]+),review_status\.eq\.approved\)/);
    if (or) rows = rows.filter((r) => r.submitted_by === or[1] || r.review_status === "approved");
    const bySub = u.match(/[?&]submitted_by=eq\.([^&]+)/);
    if (bySub) rows = rows.filter((r) => r.submitted_by === decodeURIComponent(bySub[1]));
    return ok(rows.map((r) => ({ ...r })));
  }
  return ok([]);
};

const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };
async function call(file, body, headers = {}, method = "POST") {
  delete require.cache[require.resolve(file)];
  const h = require(file); const res = mkRes();
  await h({ method, body, headers, query: {} }, res); return res;
}

test.beforeEach(() => {
  reset();
  Object.assign(process.env, { SUPABASE_URL: "http://sb.local", SUPABASE_SERVICE_KEY: "svc", ANTHROPIC_API_KEY: "x", RESEND_API_KEY: "re_x", EMAIL_FROM: "n@example.test" });
  for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) process.env[k] = crypto.randomBytes(32).toString("base64");
  delete process.env.AI_ANALYSIS_ENABLED; delete process.env.BILLING_ENABLED; delete process.env.CORS_ALLOWED_ORIGINS;
});

const INGEST = {
  mode: "analyze", reportText: "Inspector: Pat CANARYNARRATIVE, Canaryco Sample Inspections LLC, TREC #99991. Client: Dana CANARYBUYER. Property: 4821 Canary Lane, Canaryville, TX 78701. Call 555-0142. Year built 1987. Roof shows wear; GFCI missing in kitchen.",
  inspectorName: "Pat CANARYNARRATIVE", companyName: "Canaryco Sample Inspections LLC", licenseNo: "TREC #99991", propertyAddress: "4821 Canary Lane, Canaryville, TX 78701",
  inspectionDate: "2026-04-12", buyerEmail: "canary.buyer@example.test", sellerEmail: "canary.seller@example.test", realtorEmail: "", yearBuilt: 1987, propertyType: "Single family",
};

// ── AI_ANALYSIS_ENABLED ───────────────────────────────────────────────────
test("AI flag off (default): analyze makes no model call and stores nothing; parse is model-free", async () => {
  for (const v of [undefined, "1", "TRUE", "yes"]) {
    if (v === undefined) delete process.env.AI_ANALYSIS_ENABLED; else process.env.AI_ANALYSIS_ENABLED = v;
    const res = await call("../api/analyze", INGEST, bear("t-realtor"));
    assert.strictEqual(res.code, 503);
    assert.strictEqual(res.body.error, "AI_ANALYSIS_DISABLED");
  }
  const p = await call("../api/analyze", { mode: "parse", reportText: INGEST.reportText }, bear("t-realtor"));
  assert.strictEqual(p.code, 200);
  assert.strictEqual(db.llm.length, 0, "no model call with the flag off");
  assert.ok(!db.calls.some((c) => c.u.includes("anthropic")));
  assert.ok(!db.calls.some((c) => c.u.includes("inspection_reports") && c.m === "POST"), "nothing stored");
  assert.deepStrictEqual(Object.keys(p.body.parsed).sort(), ["state", "yearBuilt", "zip3"]);
  assert.ok(!CANARY.test(JSON.stringify(p.body)), JSON.stringify(p.body));
});

test("parse with AI on sends only redacted text to the model and returns coarse fields only", async () => {
  process.env.AI_ANALYSIS_ENABLED = "true";
  const p = await call("../api/analyze", { mode: "parse", reportText: INGEST.reportText }, bear("t-realtor"));
  assert.strictEqual(p.code, 200);
  assert.strictEqual(db.llm.length, 1);
  assert.ok(!CANARY.test(db.llm[0]), "model input must be redacted");
  const keys = Object.keys(p.body.parsed);
  for (const k of ["inspectorName", "companyName", "licenseNo", "street", "zip", "buyerEmail", "sellerEmail", "realtorEmail"]) assert.ok(!keys.includes(k), k);
  assert.ok(!CANARY.test(JSON.stringify(p.body)));
});

// ── Ingest: encrypted at rest, redacted before the model, quarantined pending review ─────────────────
async function ingest() {
  process.env.AI_ANALYSIS_ENABLED = "true";
  const res = await call("../api/analyze", INGEST, bear("t-realtor"));
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  return res;
}

test("ingest encrypts identity, stores no plaintext PII, redacts model input/output, and returns no model text", async () => {
  const res = await ingest();
  assert.match(res.body.reportPublicId, /^rpt_[A-Za-z0-9_-]{22}$/);
  assert.strictEqual(res.body.reportId, res.body.reportPublicId);
  assert.strictEqual(res.body.status, "needs_review");
  assert.ok(!("analysis" in res.body));
  assert.ok(!CANARY.test(JSON.stringify(res.body)) && !/1987/.test(JSON.stringify(res.body)));
  // model input
  assert.strictEqual(db.llm.length, 1);
  assert.ok(!CANARY.test(db.llm[0]), "raw identity forwarded to the model");
  // storage: every DB write is free of plaintext canaries
  const writes = db.calls.filter((c) => c.u.includes("/rest/v1/") && (c.m === "POST" || c.m === "PATCH")).map((c) => c.body).join("\n");
  // The coarse city is stored in its own column for server-side k-gating (shown only if k>=10 and pop>20,000).
  const writesSansCity = writes.replace(/"city":"Canaryville"/g, "");
  assert.ok(!CANARY.test(writesSansCity), "plaintext PII written to the DB: " + (writesSansCity.match(CANARY) || [])[0]);
  const row = db.reports[0];
  for (const k of ["inspector_name", "company_name", "license_no", "property_address", "buyer_email", "seller_email", "realtor_email", "report_text_excerpt"]) assert.strictEqual(row[k], null, k);
  assert.ok(row.pii_enc && row.pii_enc.ct && row.analysis_enc && row.analysis_enc.ct);
  assert.strictEqual(row.review_status, "pending");
  assert.strictEqual(row.analysis_data, null);
  assert.match(row.license_hash, /^[0-9a-f]{64}$/);
  assert.ok(!("purge_originals_after" in row), "reports are retained: ingest no longer schedules a purge");
  assert.ok(row.quarantined_at);
  // the encrypted analysis is already redacted
  const { decryptField } = require("../server/privacy/crypto");
  const stored = JSON.parse(decryptField(row.analysis_enc, `inspection_reports:${row.id}:analysis`));
  assert.ok(!CANARY.test(JSON.stringify(stored)), "model output stored unredacted: " + JSON.stringify(stored).match(CANARY));
  const pii = JSON.parse(decryptField(row.pii_enc, `inspection_reports:${row.id}:pii`));
  assert.strictEqual(pii.licenseNo, "TREC #99991");
  assert.ok(db.audit.some((a) => a.action === "ingest_quarantined"));
});

test("unapproved model output is never shown to non-staff (owner sees only a pending stub)", async () => {
  await ingest();
  const own = await call("../api/analyze", { mode: "get_reports" }, bear("t-realtor"));
  assert.strictEqual(own.code, 200);
  assert.strictEqual(own.body.reports.length, 1);
  const r = own.body.reports[0];
  assert.strictEqual(r.review_status, "pending");
  for (const k of ["summary", "findings", "analysis", "trust_score", "completeness_flags", "inspector_grade", "fraud_risk"]) assert.ok(!(k in r), k);
  assert.match(r.public_id, /^rpt_/);
  assert.strictEqual(r.state, "TX");
  assert.strictEqual(r.year_built_decade, "1980s");
  const other = await call("../api/analyze", { mode: "get_reports" }, bear("t-buyer"));
  assert.deepStrictEqual(other.body.reports, []);
  const send = await call("../api/analyze", { mode: "send_party_emails", reportId: r.public_id }, bear("t-realtor"));
  assert.strictEqual(send.code, 409);
  assert.strictEqual(db.emails.length, 0);
});

// ── Staff review ───────────────────────────────────────────────────────────
test("review: non-staff cannot approve; PII gate blocks (fail closed) and is audited; approval is audited before publish", async () => {
  const ing = await ingest();
  const pid = ing.body.reportPublicId;
  let res = await call("../api/analyze", { mode: "review_approve", reportId: pid }, bear("t-realtor"));
  assert.strictEqual(res.code, 403);
  res = await call("../api/analyze", { mode: "review_queue" }, bear("t-buyer"));
  assert.strictEqual(res.code, 403);

  const q = await call("../api/analyze", { mode: "review_queue" }, bear("t-admin"));
  assert.strictEqual(q.code, 200);
  assert.strictEqual(q.body.items.length, 1);
  assert.ok(!CANARY.test(JSON.stringify(q.body)), "review queue must show redacted text only");
  assert.strictEqual(q.body.items[0].analysis.inspectorGrade, "B", "staff see grade");

  // Reviewer edit that re-introduces PII is blocked.
  res = await call("../api/analyze", { mode: "review_approve", reportId: pid, analysis: { summary: "Inspected by Pat CANARYNARRATIVE, call 555-0142" } }, bear("t-admin"));
  assert.strictEqual(res.code, 422);
  assert.strictEqual(res.body.error, "PII_GATE_BLOCKED");
  assert.strictEqual(db.reports[0].review_status, "pending");
  assert.ok(db.audit.some((a) => a.action === "review_gate_blocked" && a.actor === "u-admin"));
  assert.ok(!CANARY.test(JSON.stringify(db.audit)));
  // Known identity that regexes alone would miss is also blocked.
  res = await call("../api/analyze", { mode: "review_approve", reportId: pid, analysis: { summary: "canarynarrative did fine work" } }, bear("t-admin"));
  assert.strictEqual(res.code, 422);

  res = await call("../api/analyze", { mode: "review_approve", reportId: pid }, bear("t-admin"));
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  const row = db.reports[0];
  assert.strictEqual(row.review_status, "approved");
  assert.strictEqual(row.reviewed_by, "u-admin");
  assert.ok(row.reviewed_at && row.published_at);
  assert.strictEqual(row.analysis_enc, null);
  const approveIdx = db.calls.findIndex((c) => c.u.includes("audit_log") && c.body.includes('"review_approve"'));
  const publishIdx = db.calls.findIndex((c) => c.m === "PATCH" && c.body.includes('"review_status":"approved"'));
  assert.ok(approveIdx > -1 && approveIdx < publishIdx, "audit must be written before publishing");
  const a = db.audit.find((x) => x.action === "review_approve");
  assert.strictEqual(a.actor, "u-admin"); assert.strictEqual(a.target_id, pid); assert.ok(a.at);
  res = await call("../api/analyze", { mode: "review_approve", reportId: pid }, bear("t-admin"));
  assert.strictEqual(res.code, 409, "already approved");
});

test("review: approval fails closed if the audit log cannot be written", async () => {
  const ing = await ingest();
  const inner = global.fetch;
  global.fetch = async (url, opts) => (String(url).includes("audit_log") ? ok({}, 500) : inner(url, opts));
  try {
    const res = await call("../api/analyze", { mode: "review_approve", reportId: ing.body.reportPublicId }, bear("t-admin"));
    assert.strictEqual(res.code, 500);
    assert.strictEqual(db.reports[0].review_status, "pending");
  } finally { global.fetch = inner; }
});

// ── k-gate + Document 4 staff-only fields ─────────────────────────────────────
function approvedRow(i, extra = {}) {
  return { id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, submitted_by: "u-someone", review_status: "approved", state: "TX", city: "Testville", zip3: "000",
    report_year: 2026, year_built: 1994, property_type: "Single family", trust_score: 80, completeness_score: 70, inspector_grade: "F", fraud_risk: "High",
    inspector_name: "Sample Inspector A", property_address: "100 Example St, Testville, TX 00000",
    analysis_data: { summary: "Roof wear consistent with age. Prepared by Sample Inspector A.", trustScore: 80, inspectorGrade: "F", fraudRisk: "High", redFlags: ["x"],
      dealBreakers: [{ item: "Roof", severity: "critical" }], notableIssues: [{ item: "GFCI", severity: "moderate" }, { item: "Grading", severity: "moderate" }], minorObservations: [] }, ...extra };
}

test("individual report list is own-reports-only: other users' approved records never appear, even at k >= 10; staff see all", async () => {
  db.reports = Array.from({ length: 9 }, (_, i) => approvedRow(i + 1));
  let res = await call("../api/analyze", { mode: "get_reports" }, bear("t-buyer"));
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(res.body.reports, [], "k=9 must return no records");

  db.reports.push(approvedRow(10));
  for (const t of ["t-buyer", "t-insp", "t-realtor"]) {
    res = await call("../api/analyze", { mode: "get_reports" }, bear(t));
    assert.strictEqual(res.code, 200, t);
    assert.deepStrictEqual(res.body.reports, [], t + " must not see other users' reports in the individual list");
    const blob = JSON.stringify(res.body);
    assert.ok(!/fraud|inspector_?grade|inspectorGrade|redFlags|"High"|"F"/i.test(blob), t + " sees staff-only fields");
    assert.ok(!/Sample Inspector|Example St|00000/.test(blob), "no identity");
  }
  // k-gated aggregate view is unchanged: at k >= 10 a non-owner view carries neutral completeness flags only.
  const { buildGroupIndex } = require("../server/privacy/kgate");
  const { toReportView } = require("../server/privacy/views");
  const gated = toReportView(db.reports[0], { staff: false, isOwner: false, index: buildGroupIndex(db.reports) });
  assert.deepStrictEqual(gated.completeness_flags, { deal_breakers: 1, notable_issues: 2, minor_observations: 0 });
  assert.strictEqual(toReportView(db.reports[0], { staff: false, isOwner: false, index: buildGroupIndex(db.reports.slice(0, 9)) }), null, "k=9 suppressed");
  res = await call("../api/analyze", { mode: "get_reports" }, bear("t-admin"));
  assert.strictEqual(res.body.reports.length, 10, "staff see all records");
  assert.ok(/inspector_grade/.test(JSON.stringify(res.body)) && /fraud_risk/.test(JSON.stringify(res.body)), "staff still get them");
});

test("k-gate: county label only when the county class has k >= 10; mixed decades generalize instead of leaking", async () => {
  const { buildGroupIndex, gateRecord, suppressSmallCells } = require("../server/privacy/kgate");
  const rows = Array.from({ length: 10 }, (_, i) => approvedRow(i, { county: "Sample County", year_built: i < 5 ? 1994 : 2005 }));
  const idx = buildGroupIndex(rows);
  const g = gateRecord(rows[0], idx);
  assert.strictEqual(g.generalized, true, "5+5 split by decade must generalize, not show a class of 5");
  assert.deepStrictEqual(g.location, { state: "TX", county: "Sample County" });
  const nine = buildGroupIndex(rows.slice(0, 9));
  assert.strictEqual(gateRecord(rows[0], nine), null);
  // population lookup > 20,000 unlocks the city label (exclusive threshold)
  const big = gateRecord(rows[0], idx, { lookupPopulation: (kind) => (kind === "city" ? 20001 : null) });
  assert.deepStrictEqual(big.location, { state: "TX", city: "Testville" });
  const eq = gateRecord(rows[0], idx, { lookupPopulation: () => 20000 });
  assert.ok(!("city" in eq.location) && !("zip3" in eq.location));
  // aggregates: small cells suppressed with complementary suppression
  const s = suppressSmallCells({ roof: 25, hvac: 4, plumbing: 12 });
  assert.strictEqual(s.cells.hvac, null);
  assert.strictEqual(s.cells.plumbing, null, "complementary suppression");
  assert.strictEqual(s.cells.roof, 25);
});

test("serializers: toPublicReport/toTeaser return nothing at k=9; teaser has no fraud/grade; fictional teaser data", () => {
  const al = require("../server/privacy/allowlist");
  const row = approvedRow(1);
  assert.strictEqual(al.toPublicReport(row, { groupSize: 9 }), null);
  assert.strictEqual(al.toTeaser(row, { groupSize: 9 }), null);
  const t = al.toTeaser(row, { groupSize: 10 });
  assert.ok(t && !/fraud|grade|High|"F"/i.test(JSON.stringify(t)));
  assert.ok(t.completeness_flags);
  for (const f of al.FICTIONAL_TEASER_RECORDS) { assert.strictEqual(f.fictional, true); assert.ok(!/fraud|grade|High/i.test(JSON.stringify(f))); }
  const v = al.toLegacyReportView(row, {});
  assert.ok(!("inspector_grade" in v) && !("fraud_risk" in v) && !("inspectorGrade" in v.analysis) && !("redFlags" in v.analysis));
  const staff = al.toLegacyReportView(row, { staff: true });
  assert.strictEqual(staff.inspector_grade, "F");
});

// ── share ─────────────────────────────────────────────────────────────────
test("share open: invited recipient gets approved, redacted, staff-field-free view; share send escapes HTML", async () => {
  const ing = await ingest();
  await call("../api/analyze", { mode: "review_approve", reportId: ing.body.reportPublicId }, bear("t-admin"));
  db.shares = [{ report_id: db.reports[0].id, recipient_email: "invited.test@example.test", expires_at: new Date(Date.now() + 1e9).toISOString() }];
  const o = await call("../api/share", { action: "open", token: "tk" }, bear("t-invited"));
  assert.strictEqual(o.code, 200);
  const blob = JSON.stringify(o.body);
  assert.ok(!CANARY.test(blob), "leak: " + (blob.match(CANARY) || [])[0]);
  assert.ok(!/fraud|inspector_?grade|inspectorGrade|"High"/i.test(blob));
  assert.ok(o.body.report.summary, "approved summary is visible");
  assert.ok(!("completeness_flags" in o.body.report), "k=1 => no completeness flags");

  db.emails = [];
  const s = await call("../api/share", { action: "send", reportId: ing.body.reportPublicId, recipientEmail: "v@example.test", senderName: "<b>Phish</b>\r\nBcc: x", inspectorName: "<i>Pat</i>", propertyAddress: "<i>4821 Canary Lane</i>" }, bear("t-realtor"));
  assert.strictEqual(s.code, 200);
  const html = db.emails[0].html;
  assert.ok(!/<b>Phish|<i>/.test(html) && /Phish/.test(html));
  assert.ok(!/Canary|Pat/.test(html), "inspector name / address are not put in share emails");
  assert.ok(!/[\r\n]/.test(db.emails[0].subject));
});

test("party emails (approved only) are escaped and carry no grade, fraud label, inspector name or address", async () => {
  const ing = await ingest();
  await call("../api/analyze", { mode: "review_approve", reportId: ing.body.reportPublicId, analysis: { summary: "Roof <script>x</script> wear.", emailBuyer: "<img src=x onerror=1> please review", recommendation: "Repair <b>roof</b>.", completenessScore: 70 } }, bear("t-admin"));
  assert.strictEqual(db.reports[0].review_status, "approved");
  const res = await call("../api/analyze", { mode: "send_party_emails", reportId: ing.body.reportPublicId }, bear("t-realtor"));
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(res.body.notified.sort(), ["buyer", "seller"]);
  for (const e of db.emails) {
    assert.ok(!/<img|<b>roof|<script/.test(e.html));
    assert.ok(!/Grade|Fraud|Risk|Canary|CANARY|Canaryco/.test(e.html + e.subject));
  }
});

// ── CORS + errors ───────────────────────────────────────────────────────────
test("CORS: only allowlisted origins are echoed; no wildcard on any route", async () => {
  const fs = require("fs");
  for (const f of fs.readdirSync(__dirname + "/../api")) assert.ok(!/Allow-Origin",\s*"\*"/.test(fs.readFileSync(__dirname + "/../api/" + f, "utf8")), f);
  let res = await call("../api/analyze", {}, { origin: "https://evil.example" }, "OPTIONS");
  assert.strictEqual(res.code, 403);
  assert.ok(!("Access-Control-Allow-Origin" in res.headers));
  res = await call("../api/analyze", {}, { origin: "https://www.inspectortrust.com" }, "OPTIONS");
  assert.strictEqual(res.code, 204);
  assert.strictEqual(res.headers["Access-Control-Allow-Origin"], "https://www.inspectortrust.com");
  process.env.CORS_ALLOWED_ORIGINS = "https://preview.example.test";
  res = await call("../api/share", { action: "open" }, { origin: "https://preview.example.test" });
  assert.strictEqual(res.headers["Access-Control-Allow-Origin"], "https://preview.example.test");
});

test("errors never include details, upstream text or err.message", async () => {
  const fs = require("fs");
  for (const f of fs.readdirSync(__dirname + "/../api")) {
    const src = fs.readFileSync(__dirname + "/../api/" + f, "utf8");
    assert.ok(!/details?:\s*(?!.*\/\/)/.test(src.replace(/\/\/.*$/gm, "")), f + " returns details");
    assert.ok(!/json\(\{[^}]*err(?:or)?\.message/.test(src) && !/"Server error: " \+/.test(src), f + " echoes err.message");
  }
  const inner = global.fetch;
  global.fetch = async () => { throw new Error("upstream secret text"); };
  try {
    const res = await call("../api/share", { action: "send", reportId: "rpt_aaaaaaaaaaaaaaaaaaaaaa", recipientEmail: "a@example.test" }, bear("t-realtor"));
    assert.ok(!JSON.stringify(res.body).includes("upstream secret"));
  } finally { global.fetch = inner; }
});

// ── redactor recall (B3) ──────────────────────────────────────────────────────
test("redact recall: narrative names, companies, 7-digit phones, at/dot emails, PO boxes, ZIP5, GPS, parcel IDs", () => {
  const { redact, scan } = require("../server/privacy/redact");
  const samples = {
    "inspected by Zed Fictitious on site": /Zed|Fictitious/, "Prepared by Canaryco Sample Inspections LLC": /Canaryco/, "call 555-0142 anytime": /0142/,
    "mail me at jane at example dot com": /jane|example/, "PO Box 123, Austin": /Box 123/, "located in 78701": /78701/, "30.2672, -97.7431": /30\.2672/,
    "Parcel ID 01-2345-6789": /2345/, "on April 12, 2026": /April 12/, "CLIENT NAME: JANE Q PUBLIC": /JANE/, "9876 Sampleton Hollow": /9876/,
    "License 99999": /99999/, "Signed Zed Fictitious": /Fictitious/, "Thanks, Mrs. Example for access": /Example/,
  };
  for (const [s, rx] of Object.entries(samples)) { const out = redact(s); assert.ok(!rx.test(out), `${s} -> ${out}`); assert.deepStrictEqual(scan(out), [], s); }
  for (const clean of ["Roof shows normal wear for age.", "The 1987 home has 2,400 sq ft; contact a licensed roofer.", "Call HVAC tech to service the unit.", "Water heater is 12 years old (40 gallon)."]) {
    assert.strictEqual(redact(clean), clean, clean);
  }
});

test("logs from the whole ingest -> review -> share flow contain no canary PII, emails or tokens", async () => {
  const lines = []; const o = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a) => lines.push(a.map(String).join(" "));
  try {
    const inner = global.fetch;
    // force upstream failures so error paths log too
    global.fetch = async (url, opts) => (String(url).includes("api.resend.com") ? ok({ message: "bounce for canary.buyer@example.test" }, 500) : inner(url, opts));
    const ing = await ingest();
    await call("../api/analyze", { mode: "review_approve", reportId: ing.body.reportPublicId }, bear("t-admin"));
    await call("../api/analyze", { mode: "send_party_emails", reportId: ing.body.reportPublicId }, bear("t-realtor"));
    await call("../api/share", { action: "send", reportId: ing.body.reportPublicId, recipientEmail: "v@example.test" }, bear("t-realtor"));
    global.fetch = inner;
  } finally { Object.assign(console, o); }
  const blob = lines.join("\n");
  assert.ok(lines.length > 0, "error paths should log something");
  assert.ok(!CANARY.test(blob) && !/@|Bearer|eyJ/.test(blob), blob.slice(0, 400));
});
