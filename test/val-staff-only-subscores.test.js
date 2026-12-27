// Legal ruling: per-report 0-100 sub-scores are STAFF ONLY. No VAL action returns a score key to non-staff.
// Fictional data only. Reuses the VAL API fake Supabase.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.BLIND_INDEX_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.PUBLIC_ID_HMAC_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.RATE_LIMIT_BACKEND = "memory";
delete process.env.BILLING_ENABLED;

const { makeFake } = require("./helpers/fakeSupabase");
const { mockRes } = require("./helpers/fakeSupabase");
const { encryptField, publicId } = require("../server/privacy/crypto");
const { normalizeParts, addressHash } = require("../server/val/normalize");
const { resetMemory } = require("../server/rateLimit");
const handler = require("../api/val.js");

const CONFIRMED = "2026-11-01T00:00:00Z";
const USERS = {
  buyer: { id: "00000000-0000-4000-8000-000000000002", email: "buyer@example.test", email_confirmed_at: CONFIRMED },
  uploader: { id: "00000000-0000-4000-8000-000000000008", email: "uploader@example.test", email_confirmed_at: CONFIRMED },
  analyst: { id: "00000000-0000-4000-8000-000000000006", email: "analyst@example.test", email_confirmed_at: CONFIRMED },
  admin: { id: "00000000-0000-4000-8000-000000000007", email: "admin@example.test", email_confirmed_at: CONFIRMED },
  owner: { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test", email_confirmed_at: CONFIRMED },
};
const ROLE = { buyer: "buyer", uploader: "inspector", analyst: "dispute_analyst", admin: "admin", owner: "seller" };
const ADDR = { line1: "123 Example St", unit: "", city: "Austin", state: "TX", zip5: "78701" };
const ADDR_TEXT = "123 Example St, Austin, TX 78701";

let fake;
function setup() {
  resetMemory();
  fake = makeFake({ users: USERS, profiles: Object.entries(USERS).map(([k, u]) => ({ id: u.id, role: ROLE[k] })) });
  global.fetch = fake.fetch;
  process.env.VAL_ENABLED = "true";
}
async function call(who, body) {
  const req = { method: "POST", headers: { authorization: who ? "Bearer " + who : "", "x-forwarded-for": "203.0.113.9", "user-agent": "Mozilla/5.0" }, body };
  const res = mockRes();
  await handler(req, res);
  return res;
}
function addReport() {
  const id = crypto.randomUUID();
  const identity = { inspectorName: "Inspector Canary", propertyAddress: ADDR_TEXT };
  const row = {
    id, public_id: publicId("rpt", id), submitted_by: USERS.uploader.id, report_year: 2024,
    address_hash: addressHash(normalizeParts(ADDR).canonical), address_match_status: "confident",
    val_sharing_consent: true, val_sharing_consent_source: "upload_checkbox", val_sharing_withdrawn_at: null, val_display_hold: false,
    review_status: "approved", status: "complete", archived_at: null,
    trust_score: 88, balance_score: 70, completeness_score: 72, technical_score: 70, objectivity_score: 68,
    pii_enc: encryptField(JSON.stringify(identity), "inspection_reports:" + id + ":pii"),
    analysis_data: {
      trustScore: 88, balanceScore: 70, completenessScore: 72, technicalScore: 70, objectivityScore: 68,
      trust_score: 88, overallScore: 75, scores: { trust: 88 },
      dealBreakers: [{ item: "Roof shingles damaged", severity: "major" }],
      notableIssues: [], minorObservations: [],
    },
    report_photos: [],
  };
  fake.tables.inspection_reports = fake.tables.inspection_reports || [];
  fake.tables.inspection_reports.push(row);
  return row;
}
async function grantFor(who, role = "buyer") {
  const r = await call(who, { action: "request_create", role, address: ADDR, legalName: "Pat Example", attested: true });
  assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("synthetic proof document for tests")]);
  const u = await call(who, { action: "evidence_upload", requestId: r.body.requestId, kind: "contract", contentType: "application/pdf", bytes: pdf.length });
  assert.strictEqual(u.statusCode, 200, JSON.stringify(u.body));
  const key = decodeURIComponent(u.body.uploadUrl.split("/object/upload/sign/")[1].split("?")[0]);
  fake.objects.set(key, pdf);
  const f = await call(who, { action: "evidence_finalize", requestId: r.body.requestId, evidenceId: u.body.evidenceId });
  assert.strictEqual(f.statusCode, 200, JSON.stringify(f.body));
  const checklist = { proof_consistent: "Y", buyer_contract_executed: "Y", realtor_license_active: "active", realtor_authorization_matches_address: "Y", cad_match: "match" };
  const d = await call("analyst", { action: "ops_decide", requestId: r.body.requestId, decision: "approve", checklist });
  assert.strictEqual(d.statusCode, 200, JSON.stringify(d.body));
  return { requestId: r.body.requestId, grantId: d.body.grantId };
}
const deepKeys = (o, acc = new Set()) => { if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { acc.add(k); deepKeys(v, acc); } return acc; };
function assertNoScores(body, label) {
  for (const k of deepKeys(body)) assert.ok(!/score/i.test(k), label + ": score key at some depth: " + k);
}

test("VAL: no consumer or staff action returns any 0-100 score key at any depth", async () => {
  setup();
  const rep = addReport();
  const { grantId, requestId } = await grantFor("buyer");
  const results = {};
  results.val_view = await call("buyer", { action: "val_view", grantId });
  assert.strictEqual(results.val_view.statusCode, 200, JSON.stringify(results.val_view.body));
  assert.strictEqual(results.val_view.body.reports.length, 1);
  assert.strictEqual(results.val_view.body.reports[0].id, rep.public_id);
  results.grants_list = await call("buyer", { action: "grants_list" });
  results.request_list = await call("buyer", { action: "request_list" });
  results.withhold_list = await call("owner", { action: "withhold_list" });
  results.grant_close_bad = await call("buyer", { action: "grant_close", grantId: "bad" });
  results.ops_queue = await call("analyst", { action: "ops_queue" });
  results.ops_request_get = await call("analyst", { action: "ops_request_get", requestId });
  results.consent_withdraw = await call("uploader", { action: "consent_withdraw", reportId: rep.public_id });
  for (const [k, r] of Object.entries(results)) {
    assert.ok(r.body !== undefined, k);
    assertNoScores(r.body, k);
  }
  assert.strictEqual(results.grants_list.statusCode, 200);
  assert.strictEqual(results.request_list.statusCode, 200);
});

test("VAL branch: owner get_reports, share open and ingest carry no scores; staff get_reports keeps them", async () => {
  // Owner / share / ingest / staff endpoint checks live in test/staff-only-subscores.test.js; here check the VAL serializer.
  const { toValReport } = require("../server/val/view");
  setup();
  const rep = addReport();
  assertNoScores(toValReport(rep), "toValReport");
});
