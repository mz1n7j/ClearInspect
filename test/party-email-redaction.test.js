// Party-email + approved-view publish gate (P1: send_party_emails emailed raw legacy analysis_data).
// Synthetic canary data only (example.test, 555-01xx, "Sample"/"Canary" markers). All network is stubbed.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { encryptField } = require("../server/privacy/crypto");
const { toReportView, gateApprovedAnalysis } = require("../server/privacy/views");

const ROLES = { "t-admin": ["u-admin", "admin.test@example.test", "admin"], "t-owner": ["u-owner", "owner.test@example.test", "buyer"],
  "t-other": ["u-other", "other.test@example.test", "buyer"] };
const bear = (t) => ({ authorization: "Bearer " + t });
const RID = "11111111-0000-4000-8000-000000000042";
const PID = "rpt_Ab3CdEfGhIjKlMnOpQrStU";

const PII = { inspectorName: "Quinn CANARYSAMPLETON", companyName: "Canarysampleton Home Checks", licenseNo: "TREC #55512",
  propertyAddress: "77 Canarysample Rd, Canaryville, TX 70001", buyerEmail: "canarybuyer.sample@example.test",
  sellerEmail: "canaryseller.sample@example.test", realtorEmail: "canaryrealtor.sample@example.test" };
const LEAK = /CANARYSAMPLETON|Canarysampleton|Canarysample|55512|canarybuyer|canaryseller|canaryrealtor|555-?0199|555-?0177/i;

// Raw legacy model output, as stored unredacted in analysis_data before the privacy pipeline.
const RAW_LEGACY = {
  trustScore: 80, inspectorGrade: "B", fraudRisk: "Low",
  summary: "Inspected by Quinn CANARYSAMPLETON of Canarysampleton Home Checks (TREC #55512). Property at 77 Canarysample Rd. Buyer phone 512-555-0199.",
  concerns: ["Ask CANARYSAMPLETON about the roof"], strengths: ["Solid foundation"],
  recommendation: "Contact canarybuyer.sample@example.test or call 555-0177",
  dealBreakers: [{ item: "Leak near 77 Canarysample Rd", severity: "major", recommendation: "Call Quinn CANARYSAMPLETON" }],
  emailBuyer: "Hi, this is Quinn CANARYSAMPLETON from Canarysampleton Home Checks. Your home at 77 Canarysample Rd looks fine.",
  emailSeller: "Seller note from Canarysampleton Home Checks, 512-555-0199.",
  emailRealtor: "Realtor note: reach canaryrealtor.sample@example.test.",
  inspectorName: "Quinn CANARYSAMPLETON", propertyAddress: "77 Canarysample Rd",
};
const CLEAN = { summary: "Roof is aged and should be evaluated.", strengths: ["Solid foundation"], concerns: ["GFCI missing in kitchen"],
  recommendation: "Have a licensed electrician add GFCI protection.", emailBuyer: "Your inspection summary is ready to review.",
  emailSeller: "Summary attached.", emailRealtor: "Summary attached." };

let db;
const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => (j === undefined ? "" : JSON.stringify(j)) });
global.fetch = async (url, opts = {}) => {
  const u = decodeURIComponent(String(url)); const m = opts.method || "GET"; const body = opts.body ? JSON.parse(opts.body) : undefined;
  const hdr = opts.headers || {};
  if (u.includes("/auth/v1/user")) { const t = String(hdr.Authorization || "").replace("Bearer ", ""); const r = ROLES[t]; return r ? ok({ id: r[0], email: r[1] }) : ok({ msg: "bad" }, 401); }
  const mm = u.match(/profiles\?id=eq\.([^&]+)/);
  if (mm && m === "GET") { const r = Object.values(ROLES).find((x) => x[0] === mm[1]); return ok(r ? [{ id: r[0], role: r[2], subscription_status: "free_beta" }] : []); }
  if (u.includes("api.resend.com")) { db.emails.push(body); return ok({ id: "em1" }); }
  if (u.includes("/rest/v1/report_shares")) { if (m === "POST") db.shares.push(body); return ok(m === "POST" ? undefined : [], m === "POST" ? 201 : 200); }
  if (u.includes("/rest/v1/email_sends")) { if (m === "POST") db.sends.push(body); return ok([{}]); }
  if (u.includes("/rest/v1/audit_log")) return ok(undefined, 201);
  if (u.includes("/rest/v1/inspection_reports")) {
    let rows = db.reports;
    const byPid = u.match(/public_id=eq\.([^&]+)/), byId = u.match(/[?&]id=eq\.([^&]+)/);
    if (byPid) rows = rows.filter((r) => r.public_id === byPid[1]); else if (byId) rows = rows.filter((r) => r.id === byId[1]);
    return ok(rows.map((r) => ({ ...r })));
  }
  return ok([]);
};
const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };
async function call(body, headers = {}) {
  delete require.cache[require.resolve("../api/analyze")];
  const h = require("../api/analyze"); const res = mkRes();
  await h({ method: "POST", body, headers, query: {} }, res); return res;
}
function report(analysis, extra = {}) {
  return { id: RID, public_id: PID, submitted_by: "u-owner", review_status: "approved", status: "complete", archived_at: null,
    created_at: "2026-06-01T00:00:00Z", pii_enc: encryptField(JSON.stringify(PII), "inspection_reports:" + RID + ":pii"),
    buyer_email: null, seller_email: null, realtor_email: null, analysis_data: analysis, ...extra };
}
const logs = [];
const origConsole = { ...console };
test.beforeEach(() => {
  db = { reports: [], emails: [], shares: [], sends: [] };
  Object.assign(process.env, { SUPABASE_URL: "http://sb.local", SUPABASE_SERVICE_KEY: "svc", RESEND_API_KEY: "re_x", EMAIL_FROM: "n@example.test" });
  for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) process.env[k] = crypto.randomBytes(32).toString("base64");
  logs.length = 0;
  for (const m of ["log", "warn", "error", "info"]) console[m] = (...a) => logs.push(a.map(String).join(" "));
});
test.afterEach(() => Object.assign(console, origConsole));

const send = (tok = "t-owner") => call({ mode: "send_party_emails", reportId: PID }, bear(tok));

test("legacy raw analysis_data: party emails carry no inspector name, company, license, street, party email or phone", async () => {
  db.reports = [report(RAW_LEGACY)];
  const res = await send();
  assert.ok([200, 422].includes(res.code), JSON.stringify(res.body));
  for (const e of db.emails) assert.ok(!LEAK.test(e.html + e.subject), "leak in email: " + ((e.html + e.subject).match(LEAK) || [])[0]);
  assert.ok(!LEAK.test(JSON.stringify(res.body)), "leak in response");
  if (res.code === 200) {
    assert.deepStrictEqual(res.body.notified.sort(), ["buyer", "realtor", "seller"]);
    assert.ok(db.emails.some((e) => /Solid foundation/.test(e.html)), "non-identity content still delivered");
  } else assert.strictEqual(db.emails.length, 0);
  assert.ok(!LEAK.test(logs.join("\n")), "PII logged");
});

test("legacy raw analysis_data: approved non-staff views (owner, invited) carry no identity values; staff view still works", () => {
  const row = report(RAW_LEGACY);
  for (const ctx of [{ isOwner: true }, { invited: true }]) {
    const v = toReportView(row, ctx);
    assert.ok(v);
    assert.ok(!LEAK.test(JSON.stringify(v)), "leak in view: " + (JSON.stringify(v).match(LEAK) || [])[0]);
    assert.ok(!/inspectorGrade|fraudRisk|emailBuyer/.test(JSON.stringify(v.analysis || {})), "staff-only / draft keys");
  }
  const staff = toReportView(row, { staff: true });
  assert.ok(staff && staff.analysis, "staff still see the analysis");
  assert.strictEqual(staff.analysis.inspectorGrade, "B");
});

test("normal approved redacted report still emails all parties with its content", async () => {
  db.reports = [report(CLEAN)];
  const res = await send();
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.deepStrictEqual(res.body.notified.sort(), ["buyer", "realtor", "seller"]);
  assert.strictEqual(db.emails.length, 3);
  const buyer = db.emails.find((e) => String(e.to).includes("canarybuyer"));
  assert.match(buyer.html, /Your inspection summary is ready to review\./);
  for (const e of db.emails) { assert.match(e.html, /GFCI missing/); }
  assert.ok(res.body.report && res.body.report.analysis_data, "owner response still has the analysis");
  const v = toReportView(report(CLEAN), { isOwner: true });
  assert.strictEqual(v.analysis_data.summary, CLEAN.summary);
});

test("fail closed: undecryptable vault sends nothing and returns 503 PARTY_EMAIL_VAULT_UNAVAILABLE; view withholds model output", async () => {
  db.reports = [report(CLEAN)];
  process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64"); // rotated/wrong key
  const res = await send();
  assert.strictEqual(res.code, 503);
  assert.strictEqual(res.body.code, "PARTY_EMAIL_VAULT_UNAVAILABLE");
  assert.strictEqual(db.emails.length, 0);
  assert.strictEqual(db.shares.length, 0, "no share tokens minted");
  assert.strictEqual(db.sends.length, 0);
  const v = toReportView(db.reports[0], { isOwner: true });
  for (const k of ["analysis", "analysis_data", "summary", "findings"]) assert.ok(!(k in v), k);
  assert.ok(toReportView(db.reports[0], { staff: true }).analysis, "staff view unaffected");
});

test("fail closed: malformed analysis_data sends nothing (422) and the view withholds model output", async () => {
  for (const bad of [["array"], 42, "{not json"]) {
    db = { reports: [report(bad)], emails: [], shares: [], sends: [] };
    const res = await send();
    assert.strictEqual(res.code, 422, JSON.stringify(bad));
    assert.strictEqual(res.body.code, "PARTY_EMAIL_NOT_PUBLISHABLE");
    assert.strictEqual(db.emails.length, 0);
    const v = toReportView(db.reports[0], { isOwner: true });
    assert.ok(!("analysis_data" in v) && !("analysis" in v));
  }
});

test("obfuscated party email in a draft never reaches the email body", async () => {
  const probe = { ...CLEAN, emailBuyer: "Reach the buyer at canarybuyer.sample [at] example [dot] test" };
  const g = gateApprovedAnalysis(report(probe), { partyDrafts: true });
  db.reports = [report(probe)];
  const res = await send();
  if (!g.ok) { assert.strictEqual(res.code, 422); assert.strictEqual(db.emails.length, 0); }
  else for (const e of db.emails) assert.ok(!/canarybuyer\.sample \[at\]/.test(e.html), "obfuscated party email leaked");
});

test("non-owner non-staff refused (403); pending reports still 409; nothing sent", async () => {
  db.reports = [report(CLEAN)];
  assert.strictEqual((await send("t-other")).code, 403);
  db.reports = [report(CLEAN, { review_status: "pending" })];
  assert.strictEqual((await send()).code, 409);
  assert.strictEqual(db.emails.length, 0);
});
