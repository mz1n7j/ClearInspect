// InspectQA low-severity follow-ups + /api/auth "me". Synthetic data only; all network stubbed.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

const USERS = { "t-admin": { id: "u-admin", email: "admin.test@example.test", role: "admin" },
  "t-analyst": { id: "u-analyst", email: "analyst.test@example.test", role: "dispute_analyst" },
  "t-buyer": { id: "u-buyer", email: "buyer.test@example.test", role: "buyer" },
  "t-other": { id: "u-other", email: "other.test@example.test", role: "buyer" },
  "t-insp": { id: "u-insp", email: "inspector.test@example.test", role: "inspector" },
  "t-noprof": { id: "u-noprof", email: "noprof.test@example.test", role: null } };
const bear = (t) => ({ authorization: `Bearer ${t}` });
const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };
async function call(file, body, headers = {}) {
  delete require.cache[require.resolve(file)];
  const res = mkRes(); await require(file)({ method: "POST", body, headers, query: {} }, res); return res;
}
const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });

let st;
global.fetch = async (url, opts = {}) => {
  const u = decodeURIComponent(String(url)); const m = opts.method || "GET";
  st.calls.push({ u, m, body: opts.body ? String(opts.body) : "" });
  const hdr = opts.headers || {};
  if (u.includes("/auth/v1/user")) { const t = String(hdr.Authorization || hdr.authorization || "").replace("Bearer ", ""); const x = USERS[t]; return x ? ok({ id: x.id, email: x.email }) : ok({ msg: "bad" }, 401); }
  if (u.includes("/rest/v1/profiles?id=eq.")) { const id = u.match(/id=eq\.([^&]+)/)[1]; const x = Object.values(USERS).find((v) => v.id === id); return ok(x && x.role ? [{ id, role: x.role, email: x.email, name: "n" }] : []); }
  if (u.includes("/rest/v1/profiles?license_number")) return ok([]);
  if (u.includes("/rest/v1/inspection_reports?submitted_by=eq.")) { const id = u.match(/submitted_by=eq\.([^&]+)/)[1]; return ok(st.reports.filter((r) => r.submitted_by === id).map((r) => ({ id: r.id }))); }
  if (u.includes("/rest/v1/disputes?status=eq.pending")) return ok(st.disputes.filter((d) => d.status === "pending").map((d) => ({ report_id: d.report_id })));
  if (u.includes("/rest/v1/disputes?status=eq.approved")) return ok(st.disputes.filter((d) => d.status === "approved"));
  if (u.includes("api.stripe.com/v1/checkout/sessions/")) { const id = u.split("/sessions/")[1]; const s = st.sessions[id]; return s ? ok(s) : ok({ error: {} }, 404); }
  if (u.includes("/rest/v1/inspector_profiles?stripe_session_id=eq.")) { const id = u.match(/stripe_session_id=eq\.([^&]+)/)[1]; return ok(st.profiles.filter((p) => p.stripe_session_id === id).map((p) => ({ id: p.id }))); }
  if (u.endsWith("/rest/v1/inspector_profiles") && m === "POST") { const b = JSON.parse(opts.body); const row = { id: `ip${st.profiles.length + 1}`, ...b }; st.profiles.push(row); return ok([row], 201); }
  return ok([]);
};

test.beforeEach(() => {
  st = { calls: [], reports: [], disputes: [], sessions: {}, profiles: [] };
  Object.assign(process.env, { SUPABASE_URL: "http://sb.local", SUPABASE_SERVICE_KEY: "svc", STRIPE_SECRET_KEY: "sk_test_x" });
  process.env.PUBLIC_ID_HMAC_KEY_B64 = crypto.randomBytes(32).toString("base64");
  delete process.env.BILLING_ENABLED;
});

// (1) nested-key allowlist with types
test("findings: nested keys are allowlisted and typed; junk items, nested objects and extra keys are dropped", () => {
  const { toPublicAnalysis } = require("../server/privacy/allowlist");
  const a = toPublicAnalysis({
    trustScore: "77", completenessScore: { evil: 1 },
    dealBreakers: [
      { item: "Roof leak", severity: "CRITICAL", recommendation: "Repair", inspectorName: "X", meta: { email: "a@example.test" }, isCosmeticOverreach: "yes" },
      { item: { name: "nested" }, severity: "major" }, "bare string", ["arr"], null,
    ],
    notableIssues: [{ item: "GFCI", severity: "bogus", recommendation: ["x"], ageAppropriate: true }],
    minorObservations: "not an array",
    strengths: ["ok", { x: 1 }, 5], summary: { nested: true },
  });
  assert.deepStrictEqual(a.dealBreakers, [{ item: "Roof leak", severity: "critical", recommendation: "Repair" }]);
  assert.deepStrictEqual(a.notableIssues, [{ item: "GFCI", ageAppropriate: true }]);
  assert.deepStrictEqual(a.minorObservations, []);
  assert.deepStrictEqual(a.strengths, ["ok"]);
  // Legal ruling: 0-100 sub-scores are staff-only, so the non-staff analysis drops them (staff keeps the clamped value).
  assert.ok(!("trustScore" in a));
  assert.strictEqual(toPublicAnalysis({ trustScore: "77" }, { staff: true }).trustScore, 77);
  assert.ok(!("completenessScore" in a) && !("summary" in a));
  assert.ok(!/inspectorName|meta|example\.test|nested/.test(JSON.stringify(a)));
});

// (2) owner's own-report free text: review-gated while pending, redacted when shown
test("owner view: pending free text is withheld; approved free text is redacted (no identity, no PII patterns)", () => {
  const { toReportView } = require("../server/privacy/views");
  const base = { id: "11111111-1111-1111-1111-111111111111", submitted_by: "u-buyer", inspector_name: "Pat Sampleton", company_name: "Sample Inspect LLC",
    property_address: "123 Example Rd, Faketown, TX 75001", state: "TX",
    analysis_data: { summary: "Inspected by Pat Sampleton of Sample Inspect LLC, call 512-555-0199, a.b@example.test", trustScore: 60 } };
  const pending = toReportView({ ...base, review_status: "pending", summary: "Pat Sampleton 512-555-0199", trust_score: 60 }, { isOwner: true });
  assert.strictEqual(pending.review_status, "pending");
  assert.ok(!("summary" in pending) && !("trust_score" in pending));
  assert.ok(!/Sampleton|555-0199|example\.test/.test(JSON.stringify(pending)));
  const approved = toReportView({ ...base, review_status: "approved", summary: "Inspected by Pat Sampleton, call 512-555-0199 or a.b@example.test at 123 Example Rd" }, { isOwner: true });
  assert.ok(approved && approved.summary, "approved summary present for owner");
  assert.ok(!/Sampleton|Sample Inspect|555-0199|example\.test|123 Example/.test(JSON.stringify(approved)), JSON.stringify(approved));
});

// (3) inspector confirm bound to caller + idempotent
function paidSession(over = {}) {
  return { id: "cs_test_abcdefghijkl", payment_status: "paid", status: "complete", customer: "cus_T1", client_reference_id: "u-insp",
    customer_details: { email: "inspector.test@example.test" },
    metadata: { kind: "inspector_listing", userId: "u-insp", name: "Synthetic Inspector", licenseNo: "TEST-0001", email: "spoof@example.test" }, ...over };
}
test("inspector confirm: binds to caller (metadata user, client_reference_id, customer email), paid AND complete, idempotent", async () => {
  process.env.BILLING_ENABLED = "true";
  const sid = "cs_test_abcdefghijkl";
  let r = await call("../api/inspector", { action: "confirm", sessionId: sid });
  assert.strictEqual(r.code, 401);
  r = await call("../api/inspector", { action: "confirm", sessionId: "../../evil" }, bear("t-insp"));
  assert.strictEqual(r.code, 400);

  st.sessions[sid] = paidSession({ status: "open" });
  r = await call("../api/inspector", { action: "confirm", sessionId: sid }, bear("t-insp"));
  assert.strictEqual(r.code, 400, "paid but not complete is rejected");

  for (const bad of [{ metadata: { ...paidSession().metadata, userId: "u-other" } }, { client_reference_id: "u-other" }, { customer: null },
    { customer_details: { email: "someone.else@example.test" } }, { metadata: { ...paidSession().metadata, kind: "correction" } }]) {
    st.sessions[sid] = paidSession(bad);
    r = await call("../api/inspector", { action: "confirm", sessionId: sid }, bear("t-insp"));
    assert.strictEqual(r.code, 403, JSON.stringify(bad));
  }
  st.sessions[sid] = paidSession();
  r = await call("../api/inspector", { action: "confirm", sessionId: sid }, bear("t-other"));
  assert.strictEqual(r.code, 403, "another signed-in user cannot redeem the session");
  assert.strictEqual(st.profiles.length, 0);

  r = await call("../api/inspector", { action: "confirm", sessionId: sid }, bear("t-insp"));
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.success, true);
  assert.strictEqual(st.profiles.length, 1);
  assert.strictEqual(st.profiles[0].user_id, "u-insp");
  assert.strictEqual(st.profiles[0].stripe_customer_id, "cus_T1");
  assert.strictEqual(st.profiles[0].email, "inspector.test@example.test", "email from verified token, not session metadata");
  r = await call("../api/inspector", { action: "confirm", sessionId: sid }, bear("t-insp"));
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.duplicate, true);
  assert.strictEqual(st.profiles.length, 1, "second confirm does not write again");
});
test("inspector register_checkout: requires sign-in and stamps user id on the session; billing off stays free", async () => {
  let r = await call("../api/inspector", { action: "register_checkout", name: "n", licenseNo: "TEST-1", email: "x@example.test" }, bear("t-insp"));
  assert.strictEqual(r.body.freeBeta, true);
  process.env.BILLING_ENABLED = "true";
  r = await call("../api/inspector", { action: "register_checkout", name: "n", licenseNo: "TEST-1" });
  assert.strictEqual(r.code, 401);
  await call("../api/inspector", { action: "register_checkout", name: "n", licenseNo: "TEST-1", email: "spoof@example.test" }, bear("t-insp"));
  const post = st.calls.find((c) => c.u.endsWith("/v1/checkout/sessions") && c.m === "POST");
  const p = new URLSearchParams(post.body);
  assert.strictEqual(p.get("client_reference_id"), "u-insp");
  assert.strictEqual(p.get("metadata[userId]"), "u-insp");
  assert.strictEqual(p.get("metadata[kind]"), "inspector_listing");
  assert.strictEqual(p.get("customer_email"), "inspector.test@example.test");
  assert.ok(/session_id=\{CHECKOUT_SESSION_ID\}/.test(p.get("success_url") || ""), p.get("success_url"));
});

// (4) disputes active
test("disputes active: staff see all (public ids + grades); owners only their own; others nothing; no internal UUIDs", async () => {
  const { publicId } = require("../server/privacy/crypto");
  st.reports = [{ id: "r-own", submitted_by: "u-buyer" }, { id: "r-x", submitted_by: "u-insp" }];
  st.disputes = [{ report_id: "r-own", status: "pending" }, { report_id: "r-x", status: "pending" }, { report_id: "r-own", status: "approved", requested_grade: "B", created_at: "2026-01-01" }];
  let r = await call("../api/disputes", { action: "active" }, bear("t-other"));
  assert.deepStrictEqual(r.body, { reportIds: [], modifiedGrades: {} });
  r = await call("../api/disputes", { action: "active" }, bear("t-buyer"));
  assert.deepStrictEqual(r.body, { reportIds: [publicId("rpt", "r-own")], modifiedGrades: {} });
  for (const t of ["t-admin", "t-analyst"]) {
    r = await call("../api/disputes", { action: "active" }, bear(t));
    assert.deepStrictEqual(r.body.reportIds.sort(), [publicId("rpt", "r-own"), publicId("rpt", "r-x")].sort());
    assert.deepStrictEqual(r.body.modifiedGrades, { [publicId("rpt", "r-own")]: "B" });
  }
  assert.ok(!/r-own|r-x/.test(JSON.stringify(r.body)));
  r = await call("../api/disputes", { action: "active" });
  assert.strictEqual(r.code, 401);
});

// /api/auth me
test("auth me: role from profiles.role (never the request), pseudonymous user id, email from verified token", async () => {
  let r = await call("../api/auth", { action: "me" });
  assert.strictEqual(r.code, 401);
  r = await call("../api/auth", { action: "me" }, bear("bogus"));
  assert.strictEqual(r.code, 401);
  r = await call("../api/auth", { action: "me", role: "admin" }, bear("t-buyer"));
  assert.strictEqual(r.code, 200);
  assert.deepStrictEqual(Object.keys(r.body).sort(), ["email", "public_user_id", "role"]);
  assert.strictEqual(r.body.role, "buyer");
  assert.strictEqual(r.body.email, "buyer.test@example.test");
  assert.match(r.body.public_user_id, /^usr_[A-Za-z0-9_-]{22}$/);
  assert.ok(!JSON.stringify(r.body).includes("u-buyer"), "no internal user id");
  assert.strictEqual(r.headers["Cache-Control"], "no-store");
  r = await call("../api/auth", { action: "me" }, bear("t-admin"));
  assert.strictEqual(r.body.role, "admin");
  r = await call("../api/auth", { action: "me" }, bear("t-noprof"));
  assert.strictEqual(r.body.role, null);
  delete process.env.PUBLIC_ID_HMAC_KEY_B64;
  r = await call("../api/auth", { action: "me" }, bear("t-buyer"));
  assert.strictEqual(r.body.public_user_id, null, "fails closed without the HMAC key");
});
