// Legal ruling: per-report 0-100 sub-scores are STAFF ONLY. Synthetic fixtures only.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) {
  process.env[k] = process.env[k] || crypto.randomBytes(32).toString("base64");
}
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.RESEND_API_KEY = "re_test";
process.env.EMAIL_FROM = "noreply@example.test";
delete process.env.BILLING_ENABLED;

const { publicId, encryptField } = require("../server/privacy/crypto");
const allow = require("../server/privacy/allowlist");

const INTERNAL = "77777777-0000-4000-8000-000000000007";
const PUBLIC = publicId("rpt", INTERNAL);

const SCORE_KEYS = [
  "trust_score", "balance_score", "completeness_score", "technical_score", "objectivity_score",
  "trustScore", "balanceScore", "completenessScore", "technicalScore", "objectivityScore",
  "overallScore", "overall_score", "scores", "avg_trust_score",
];
const deepKeys = (o, acc = new Set()) => {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { acc.add(k); deepKeys(v, acc); }
  return acc;
};
function assertNoScores(body, label) {
  const keys = deepKeys(body);
  for (const k of keys) assert.ok(!/score/i.test(k), label + ": score key present at some depth: " + k);
  for (const k of SCORE_KEYS) assert.ok(!keys.has(k), label + ": " + k);
}

const scoredAnalysis = () => ({
  summary: "Roof wear consistent with age.",
  trustScore: 81, balanceScore: 55, completenessScore: 72, technicalScore: 70, objectivityScore: 68,
  trust_score: 81, balance_score: 55, overallScore: 70, scores: { trust: 81 },
  inspectorGrade: "B", fraudRisk: "Low", redFlags: [],
  dealBreakers: [{ item: "Roof leak", severity: "major" }],
  strengths: ["Good drainage"], concerns: [], recommendation: "Monitor the roof.",
});
function row(extra = {}) {
  return {
    id: INTERNAL, public_id: PUBLIC, submitted_by: "u-owner",
    status: "complete", review_status: "approved", created_at: "2026-03-04T05:06:07Z",
    published_at: "2026-03-05T00:00:00Z", report_year: 2026, state: "TX",
    year_built: 1994, property_type: "Single family",
    trust_score: 81, balance_score: 55, completeness_score: 72, technical_score: 70, objectivity_score: 68,
    inspector_grade: "B", fraud_risk: "Low",
    buyer_email: "buyer@example.test",
    analysis_data: scoredAnalysis(),
    ...extra,
  };
}

const TOKENS = {
  owner: { id: "u-owner", email: "owner@example.test", role: "realtor" },
  invited: { id: "u-invited", email: "invited@example.test", role: "buyer", email_confirmed_at: "2026-01-01T00:00:00Z" },
  admin: { id: "u-admin", email: "admin@example.test", role: "admin" },
  analyst: { id: "u-analyst", email: "analyst@example.test", role: "dispute_analyst" },
};
let calls = [];
let emails = [];
function install({ reports = [row()] } = {}) {
  calls = []; emails = [];
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url)); const m = opts.method || "GET";
    calls.push({ u, m });
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) {
      const t = String((opts.headers && opts.headers.Authorization) || "").replace(/^Bearer /, "");
      const who = TOKENS[t];
      return who ? ok({ id: who.id, email: who.email, email_confirmed_at: who.email_confirmed_at }) : ok({}, 401);
    }
    if (u.includes("/rest/v1/profiles")) {
      const id = (u.match(/id=eq\.([^&]+)/) || [])[1] || "";
      const who = Object.values(TOKENS).find((x) => x.id === id);
      return ok(who ? [{ role: who.role, subscription_status: "free_beta", inspection_count: 0 }] : []);
    }
    if (u.includes("/rest/v1/report_shares") && m === "GET") {
      return ok([{ report_id: INTERNAL, recipient_email: "invited@example.test", token: "tok", expires_at: new Date(Date.now() + 864e5).toISOString() }]);
    }
    if (u.includes("api.resend.com")) { emails.push(JSON.parse(opts.body || "{}")); return ok({ id: "email" }); }
    if (u.includes("api.anthropic.com")) return ok({ content: [{ type: "text", text: JSON.stringify(scoredAnalysis()) }] });
    if (u.includes("/rest/v1/inspection_reports")) {
      if (m === "POST") { const b = JSON.parse(opts.body || "{}"); return ok([b], 201); }
      if (m === "PATCH") return ok(reports);
      const byPid = (u.match(/public_id=eq\.([^&]+)/) || [])[1];
      const byId = (u.match(/[?&]id=eq\.([^&]+)/) || [])[1];
      const sub = (u.match(/submitted_by=eq\.([^&]+)/) || [])[1];
      let rows = reports.slice();
      if (byPid) rows = rows.filter((r) => r.public_id === byPid);
      else if (byId) rows = rows.filter((r) => r.id === byId);
      if (sub) rows = rows.filter((r) => r.submitted_by === sub);
      return ok(rows);
    }
    if (u.includes("/rest/v1/")) return ok([], 201);
    return ok({});
  };
}
const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, removeHeader() {}, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; } }; return r; };
async function call(file, body, token) {
  delete require.cache[require.resolve(file)];
  const res = mkRes();
  await require(file)({ method: "POST", body, headers: token ? { authorization: "Bearer " + token } : {}, query: {} }, res);
  return res;
}
const reportSelects = () => calls.filter((c) => c.m === "GET" && c.u.includes("/rest/v1/inspection_reports") && /[?&]select=/.test(c.u) && !c.u.includes("state,city,zip3,county,metro,property_address"));
const selectsCol = (sel, c) => sel.some((u) => { const m = u.match(/[?&]select=([^&]*)/); return m && m[1].split(",").includes(c); });

test("owner get_reports: no 0-100 score key at any depth; non-staff SELECT omits score columns", async () => {
  install();
  const res = await call("../api/analyze", { mode: "get_reports" }, "owner");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.reports.length, 1);
  assert.strictEqual(res.body.reports[0].analysis_data.summary, "Roof wear consistent with age.");
  assertNoScores(res.body, "owner get_reports");
  const sel = reportSelects().map((c) => c.u);
  assert.ok(sel.length >= 1);
  for (const c of ["trust_score", "balance_score", "completeness_score", "technical_score", "objectivity_score", "fraud_risk", "inspector_grade"]) {
    assert.ok(!selectsCol(sel, c), "owner select must not read " + c);
  }
});

test("share open (invited recipient): no 0-100 score key at any depth; SELECT omits score columns", async () => {
  install();
  const res = await call("../api/share", { action: "open", token: "tok" }, "invited");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.ok(res.body.report, "shared report returned");
  assertNoScores(res.body, "share open");
  const sel = reportSelects().map((c) => c.u);
  assert.ok(sel.length >= 1);
  for (const c of ["trust_score", "balance_score", "completeness_score", "technical_score", "objectivity_score"]) {
    assert.ok(!selectsCol(sel, c), "share select must not read " + c);
  }
});

test("ingest (analyze) response: no 0-100 score key at any depth", async () => {
  process.env.AI_ANALYSIS_ENABLED = "true";
  process.env.ANTHROPIC_API_KEY = "anthropic-test";
  install();
  try {
    const res = await call("../api/analyze", {
      mode: "analyze", reportText: "Synthetic report text. ".repeat(20),
      propertyAddress: "1 Example Way, Testville, TX 00000", yearBuilt: 1994,
    }, "owner");
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.status, "needs_review");
    assertNoScores(res.body, "ingest");
  } finally { delete process.env.AI_ANALYSIS_ENABLED; }
});

test("send_party_emails: API response and the party email itself carry no 0-100 scores", async () => {
  install();
  const res = await call("../api/analyze", { mode: "send_party_emails", reportId: PUBLIC }, "owner");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assertNoScores(res.body, "send_party_emails");
  assert.ok(emails.length >= 1, "party email sent");
  for (const e of emails) assert.ok(!/completeness:|Balance:|score/i.test(String(e.html || "")), "party email shows no scores");
});

test("staff (admin and dispute_analyst) still get the 0-100 sub-scores", async () => {
  for (const who of ["admin", "analyst"]) {
    install();
    const res = await call("../api/analyze", { mode: "get_reports" }, who);
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    const r = res.body.reports[0];
    assert.strictEqual(r.trust_score, 81, who);
    assert.strictEqual(r.balance_score, 55, who);
    assert.strictEqual(r.completeness_score, 72, who);
    assert.strictEqual(r.technical_score, 70, who);
    assert.strictEqual(r.objectivity_score, 68, who);
    assert.strictEqual(r.analysis_data.trustScore, 81, who);
    assert.strictEqual(r.analysis_data.balanceScore, 55, who);
    const sel = reportSelects().map((c) => c.u);
    assert.ok(selectsCol(sel, "trust_score"), who + " select reads scores");
  }
});

test("staff review_queue keeps candidate scores for reviewers", async () => {
  const pending = row({ review_status: "pending", analysis_data: null,
    analysis_enc: encryptField(JSON.stringify(scoredAnalysis()), "inspection_reports:" + INTERNAL + ":analysis") });
  install({ reports: [pending] });
  const res = await call("../api/analyze", { mode: "review_queue" }, "admin");
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.items[0].analysis.trustScore, 81);
});

test("serializers: non-staff drop scores (incl. nested / unknown score keys); staff keep them; authz user views drop them", () => {
  const r = row();
  for (const out of [allow.toLegacyReportView(r), allow.toPublicReport(r), allow.toPublicAnalysis(r.analysis_data), allow.toTeaser(r, { groupSize: 10 })]) {
    if (out) assertNoScores(out, "non-staff serializer");
  }
  const staff = allow.toLegacyReportView(r, { staff: true });
  assert.strictEqual(staff.trust_score, 81);
  assert.strictEqual(staff.analysis_data.objectivityScore, 68);
  const nested = allow.stripScoreFields({ a: [{ b: { trustScore: 1, keep: 2, reportScore: 3 } }], ok: "x" });
  assert.deepStrictEqual(nested, { a: [{ b: { keep: 2 } }], ok: "x" });

  const authz = require("../server/authz");
  assertNoScores(authz.toUserReport(r), "toUserReport");
  assertNoScores(authz.stripStaffOnly(scoredAnalysis()), "stripStaffOnly");
  for (const k of SCORE_KEYS.slice(0, 10)) assert.ok(authz.FORBIDDEN_USER_REPORT_KEYS.includes(k), k);
});

test("pending owner view still hides model output and scores", async () => {
  install({ reports: [row({ review_status: "pending" })] });
  const res = await call("../api/analyze", { mode: "get_reports" }, "owner");
  assert.strictEqual(res.code, 200);
  assertNoScores(res.body, "pending owner");
});
