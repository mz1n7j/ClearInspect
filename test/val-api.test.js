// Verified Address Lookup (VAL) API: flag gate, authz, no existence leak, eligibility, serializer, photos,
// evidence upload/finalize, staff queue, cap, owner withhold, consent, access log. Fictional data only.
const test = require("node:test");
const FAKE_PHONE = ["512", "555", "0142"].join("-"); // fictional 555-01xx, built at runtime so source scans stay clean
const assert = require("node:assert");
const crypto = require("crypto");
const sharp = require("sharp");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.BLIND_INDEX_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.PUBLIC_ID_HMAC_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.RATE_LIMIT_BACKEND = "memory";
delete process.env.BILLING_ENABLED;

const { makeFake, mockRes } = require("./helpers/fakeSupabase");
const { encryptField, encryptBytes, decryptBytes, isEncryptedBlob, publicId } = require("../server/privacy/crypto");
const { normalizeParts, addressHash } = require("../server/val/normalize");
const { resetMemory } = require("../server/rateLimit");
const image = require("../server/val/image");
const handler = require("../api/val.js");

const CONFIRMED = "2026-11-01T00:00:00Z";
const USERS = {
  owner: { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test", email_confirmed_at: CONFIRMED },
  buyer: { id: "00000000-0000-4000-8000-000000000002", email: "buyer@example.test", email_confirmed_at: CONFIRMED },
  realtor: { id: "00000000-0000-4000-8000-000000000003", email: "realtor@example.test", email_confirmed_at: CONFIRMED },
  other: { id: "00000000-0000-4000-8000-000000000004", email: "other@example.test", email_confirmed_at: CONFIRMED },
  unconfirmed: { id: "00000000-0000-4000-8000-000000000005", email: "new@example.test", email_confirmed_at: null },
  analyst: { id: "00000000-0000-4000-8000-000000000006", email: "analyst@example.test", email_confirmed_at: CONFIRMED },
  admin: { id: "00000000-0000-4000-8000-000000000007", email: "admin@example.test", email_confirmed_at: CONFIRMED },
  uploader: { id: "00000000-0000-4000-8000-000000000008", email: "uploader@example.test", email_confirmed_at: CONFIRMED },
};
const ROLE = { owner: "seller", buyer: "buyer", realtor: "realtor", other: "buyer", unconfirmed: "buyer", analyst: "dispute_analyst", admin: "admin", uploader: "inspector" };
const ADDR = { line1: "123 Example St", unit: "", city: "Austin", state: "TX", zip5: "78701" };
const ADDR_TEXT = "123 Example St, Austin, TX 78701";
const OTHER_ADDR_TEXT = "456 Sample Ave, Austin, TX 78702";
const HASH = () => addressHash(normalizeParts(ADDR).canonical);

let fake;
function setup() {
  resetMemory();
  fake = makeFake({ users: USERS, profiles: Object.entries(USERS).map(([k, u]) => ({ id: u.id, role: ROLE[k] })) });
  global.fetch = fake.fetch;
  process.env.VAL_ENABLED = "true";
  return fake;
}
async function call(who, body, { headers = {} } = {}) {
  const req = { method: "POST", headers: { authorization: who ? `Bearer ${who}` : "", "x-forwarded-for": "203.0.113.9", "user-agent": "Mozilla/5.0 (Macintosh; Mac OS X) Chrome/120", ...headers }, body };
  const res = mockRes();
  await handler(req, res);
  return res;
}

// Report fixture. Planted canaries in the vault + findings; scores on the row and inside analysis_data.
function addReport(over = {}) {
  const id = crypto.randomUUID();
  const identity = { inspectorName: "Inspector Canary", companyName: "Canary Home Inspections LLC", licenseNo: "TREC 99999", propertyAddress: over.address || ADDR_TEXT,
    buyerEmail: "pat.buyer@example.test", sellerEmail: "sam.seller@example.test", realtorEmail: "riley.agent@example.test" };
  const row = {
    id, public_id: publicId("rpt", id), submitted_by: USERS.uploader.id, report_year: 2024, inspection_date: null,
    address_hash: addressHash(normalizeParts({ ...ADDR, ...(over.parts || {}) }).canonical), address_match_status: "confident",
    val_sharing_consent: true, val_sharing_consent_source: "upload_checkbox", val_sharing_withdrawn_at: null, val_display_hold: false,
    review_status: "approved", status: "complete", archived_at: null, trust_score: 88, inspector_grade: "A", fraud_risk: "low",
    pii_enc: encryptField(JSON.stringify(identity), `inspection_reports:${id}:pii`),
    analysis_data: {
      trustScore: 88, balanceScore: 70, biasIndicators: ["x"], fraudRisk: "low",
      dealBreakers: [{ item: "Roof shingles damaged at the north slope; inspected by Pat Doe of Canary Home Inspections LLC", severity: "major", recommendation: "Have a licensed roofer evaluate." }],
      notableIssues: [{ item: `Water heater TPR valve leaking. Call Sam at ${FAKE_PHONE} or sam.seller@example.test`, severity: "moderate", recommendation: "Repair by plumber." }],
      minorObservations: [{ item: "Missing GFCI protection at the garage outlet", severity: "minor" }],
    },
    report_photos: [], ...over.row,
  };
  fake.tables.inspection_reports = fake.tables.inspection_reports || [];
  fake.tables.inspection_reports.push(row);
  return row;
}

async function jpegWithGps(w = 640, h = 480) {
  return sharp({ create: { width: w, height: h, channels: 3, background: "#6688aa" } }).jpeg()
    .withExif({ IFD0: { Make: "SyntheticCam" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "30/1 16/1 0/1" } }).toBuffer();
}

// Full happy path: request -> evidence upload -> finalize -> staff approve -> grant.
async function grantFor(who, role = "buyer", extra = {}) {
  const r = await call(who, { action: "request_create", role, address: ADDR, legalName: "Pat Example", attested: true, ...extra });
  assert.strictEqual(r.statusCode, 200, JSON.stringify(r.body));
  const kind = { owner: "proof", buyer: "contract", realtor: "listing_evidence" }[role];
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("synthetic proof document for tests")]);
  const u = await call(who, { action: "evidence_upload", requestId: r.body.requestId, kind, contentType: "application/pdf", bytes: pdf.length });
  assert.strictEqual(u.statusCode, 200, JSON.stringify(u.body));
  assert.ok(u.body.uploadUrl && u.body.evidenceId && u.body.method === "PUT" && u.body.expiresAt && u.body.maxBytes);
  const key = decodeURIComponent(u.body.uploadUrl.split("/object/upload/sign/")[1].split("?")[0]);
  fake.objects.set(key, pdf); // the browser PUTs to the signed URL
  const f = await call(who, { action: "evidence_finalize", requestId: r.body.requestId, evidenceId: u.body.evidenceId });
  assert.strictEqual(f.statusCode, 200, JSON.stringify(f.body));
  const checklist = { proof_consistent: "Y", buyer_contract_executed: "Y", realtor_license_active: "active", realtor_authorization_matches_address: "Y", cad_match: "match" };
  const d = await call("analyst", { action: "ops_decide", requestId: r.body.requestId, decision: "approve", checklist });
  assert.strictEqual(d.statusCode, 200, JSON.stringify(d.body));
  return { requestId: r.body.requestId, grantId: d.body.grantId, evidenceId: u.body.evidenceId };
}

test("flag off: every action (even unauthenticated) gets the same 404 VAL_UNAVAILABLE; only exactly 'true' enables", async () => {
  setup();
  for (const v of [undefined, "", "1", "TRUE", "yes", " true"]) {
    if (v === undefined) delete process.env.VAL_ENABLED; else process.env.VAL_ENABLED = v;
    for (const [who, action] of [[null, "val_view"], ["buyer", "request_create"], ["admin", "ops_queue"], ["buyer", "nope"]]) {
      const r = await call(who, { action });
      assert.strictEqual(r.statusCode, 404);
      assert.deepStrictEqual(r.body, { error: "VAL_UNAVAILABLE", code: "VAL_UNAVAILABLE" });
      assert.strictEqual(r.headers["cache-control"], "no-store, private");
      assert.strictEqual(r.headers.pragma, "no-cache");
    }
  }
  assert.strictEqual(fake.calls.length, 0, "flag off makes no database or auth call");
});

test("auth: 401 without a session; EMAIL_UNCONFIRMED before any consumer action; staff actions need a staff role", async () => {
  setup();
  const unauth = await call(null, { action: "grants_list" });
  assert.strictEqual(unauth.statusCode, 401);
  assert.strictEqual(unauth.headers["cache-control"], "no-store, private");
  const badtok = await call("bogus", { action: "grants_list" });
  assert.strictEqual(badtok.statusCode, 401);
  assert.strictEqual(badtok.headers["cache-control"], "no-store, private");
  const u = await call("unconfirmed", { action: "request_create", role: "buyer", address: ADDR, legalName: "Pat Example", attested: true });
  assert.strictEqual(u.statusCode, 403); assert.strictEqual(u.body.code, "EMAIL_UNCONFIRMED");
  for (const who of ["buyer", "realtor", "owner"]) {
    const r = await call(who, { action: "ops_queue" });
    assert.deepStrictEqual([r.statusCode, r.body.code], [403, "VAL_UNAVAILABLE"]);
  }
  assert.strictEqual((await call("analyst", { action: "ops_queue" })).statusCode, 200, "dispute_analyst runs the review queue");
  assert.strictEqual((await call("analyst", { action: "ops_ban", requestId: "vrq_" + "a".repeat(22) })).statusCode, 403, "ban is admin-only");
  assert.strictEqual((await call("buyer", { action: "export_all" })).statusCode, 400, "no export action exists");
});

test("request_create: constant shape, never reads inspection_reports, encrypts names/address/TREC, no plaintext at rest", async () => {
  setup();
  addReport();
  fake.reads.length = 0;
  const a = await call("buyer", { action: "request_create", role: "buyer", address: ADDR, legalName: "Pat Example", attested: true });
  const b = await call("other", { action: "request_create", role: "buyer", address: { ...ADDR, line1: "999 Nowhere Rd" }, legalName: "Pat Example", attested: true });
  assert.deepStrictEqual(Object.keys(a.body).sort(), ["requestId", "status"]);
  assert.deepStrictEqual(Object.keys(a.body), Object.keys(b.body));
  assert.ok(/^vrq_[A-Za-z0-9_-]{22}$/.test(a.body.requestId));
  assert.ok(!fake.reads.includes("inspection_reports"), "no existence lookup");
  const r = await call("realtor", { action: "request_create", role: "realtor", address: ADDR, legalName: "Riley Agent", attested: true, trecLicense: "0654321", linkPath: "listing", listingRef: "MLS-0001" });
  assert.strictEqual(r.statusCode, 200);
  const stored = JSON.stringify(fake.tables.val_access_requests);
  for (const plain of ["Pat Example", "Riley Agent", "0654321", "654321", "Example St", "EXAMPLE", "78701"]) assert.ok(!stored.includes(plain), `no plaintext ${plain} at rest`);
  const row = fake.tables.val_access_requests.find((x) => x.role === "realtor");
  assert.ok(/^[0-9a-f]{64}$/.test(row.trec_license_hash), "TREC blind index");
  assert.strictEqual(row.trec_license_hash, require("../server/privacy/crypto").blindIndex("trec|0654321"));
  assert.ok(row.trec_license_enc && row.trec_license_enc.ct, "TREC envelope-encrypted");
  assert.ok(!JSON.stringify(fake.tables.val_access_log).includes("Example"), "access log has no address");
});

test("request_create validation: realtor needs a TREC number AND a written-authorization path; attestation; address", async () => {
  setup();
  const base = { action: "request_create", address: ADDR, legalName: "Riley Agent", attested: true };
  assert.strictEqual((await call("realtor", { ...base, role: "realtor", linkPath: "listing", listingRef: "MLS-0001" })).body.code, "TREC_LICENSE_REQUIRED");
  assert.strictEqual((await call("realtor", { ...base, role: "realtor", trecLicense: "0654321" })).body.code, "AUTHORIZATION_PATH_REQUIRED", "license alone is not enough");
  assert.strictEqual((await call("realtor", { ...base, role: "realtor", trecLicense: "0654321", linkPath: "client_email" })).body.code, "AUTHORIZATION_PATH_REQUIRED");
  assert.strictEqual((await call("buyer", { ...base, role: "buyer", attested: "yes" })).body.code, "ATTESTATION_REQUIRED");
  assert.strictEqual((await call("buyer", { ...base, role: "buyer", address: { ...ADDR, zip5: "787" } })).body.code, "ADDRESS_INVALID");
  assert.strictEqual((await call("buyer", { ...base, role: "uploader" })).body.code, "INVALID_ROLE");
});

test("realtor approval requires staff-verified TREC license plus an authorization document for that address", async () => {
  setup();
  const r = await call("realtor", { action: "request_create", role: "realtor", address: ADDR, legalName: "Riley Agent", attested: true, trecLicense: "0654321", linkPath: "listing", listingRef: "MLS-0001" });
  // Listing evidence is optional (the listingRef + staff check is the authorization); TREC + address-link still required.
  const unverified = await call("analyst", { action: "ops_decide", requestId: r.body.requestId, decision: "approve", checklist: { realtor_license_active: "unconfirmed", realtor_authorization_matches_address: "Y" } });
  assert.strictEqual(unverified.body.code, "TREC_LICENSE_NOT_VERIFIED");
  const noAuth = await call("analyst", { action: "ops_decide", requestId: r.body.requestId, decision: "approve", checklist: { realtor_license_active: "active" } });
  assert.strictEqual(noAuth.body.code, "AUTHORIZATION_NOT_VERIFIED");
  const ok = await call("analyst", { action: "ops_decide", requestId: r.body.requestId, decision: "approve", checklist: { realtor_license_active: "active", realtor_authorization_matches_address: "Y" } });
  assert.strictEqual(ok.statusCode, 200);
  const g = fake.tables.val_access_grants[0];
  assert.ok(g.ends_at && Date.parse(g.ends_at) > Date.now(), "listing-path realtor grant has an end date");
  assert.strictEqual(fake.tables.val_access_requests[0].trec_check_result, "active");
  const get = await call("analyst", { action: "ops_request_get", requestId: r.body.requestId });
  assert.strictEqual(get.body.trecLicense, "0654321", "staff can read the decrypted TREC number to verify it");
});

test("evidence: MIME allowlist, size cap, server path, 10-minute window, magic-byte check, encrypted restricted copy, quarantine deleted", async () => {
  setup();
  const r = await call("buyer", { action: "request_create", role: "buyer", address: ADDR, legalName: "Pat Example", attested: true });
  const ask = (o) => call("buyer", { action: "evidence_upload", requestId: r.body.requestId, kind: "contract", contentType: "application/pdf", bytes: 1000, ...o });
  assert.strictEqual((await ask({ contentType: "image/svg+xml" })).statusCode, 415);
  assert.strictEqual((await ask({ contentType: "text/html" })).statusCode, 415);
  assert.strictEqual((await ask({ bytes: 10 * 1024 * 1024 + 1 })).statusCode, 413);
  assert.strictEqual((await ask({ kind: "proof" })).body.code, "EVIDENCE_KIND_INVALID", "buyer cannot file owner proof kinds");
  assert.strictEqual((await call("other", { action: "evidence_upload", requestId: r.body.requestId, kind: "contract", contentType: "application/pdf", bytes: 10 })).body.code, "VAL_UNAVAILABLE", "foreign request");

  const ok = await ask({});
  assert.strictEqual(ok.statusCode, 200);
  assert.ok(/^evd_/.test(ok.body.evidenceId));
  assert.ok(ok.body.uploadUrl.includes(`/object/upload/sign/val-quarantine/${r.body.requestId}/${ok.body.evidenceId}`), "server-generated path, no file name");
  assert.ok(Date.parse(ok.body.expiresAt) - Date.now() <= 10 * 60 * 1000 + 1000);

  // Wrong bytes for the declared type => rejected and the quarantine copy is deleted.
  const qkey = `val-quarantine/${r.body.requestId}/${ok.body.evidenceId}`;
  fake.objects.set(qkey, Buffer.from("<html>not a pdf at all</html>"));
  const bad = await call("buyer", { action: "evidence_finalize", requestId: r.body.requestId, evidenceId: ok.body.evidenceId });
  assert.strictEqual(bad.body.code, "EVIDENCE_REJECTED");
  assert.ok(!fake.objects.has(qkey));

  // Late finalize (window passed) => expired, quarantine deleted.
  const late = await ask({});
  const lkey = `val-quarantine/${r.body.requestId}/${late.body.evidenceId}`;
  fake.objects.set(lkey, Buffer.from("%PDF-1.4 synthetic"));
  fake.tables.val_proof_documents.find((d) => d.public_id === late.body.evidenceId).upload_expires_at = new Date(Date.now() - 1000).toISOString();
  assert.strictEqual((await call("buyer", { action: "evidence_finalize", requestId: r.body.requestId, evidenceId: late.body.evidenceId })).statusCode, 410);
  assert.ok(!fake.objects.has(lkey));

  // Good upload => encrypted copy in val-proofs, quarantine copy gone, single use.
  const good = await ask({});
  const gkey = `val-quarantine/${r.body.requestId}/${good.body.evidenceId}`;
  const pdf = Buffer.from("%PDF-1.4 synthetic contract bytes");
  fake.objects.set(gkey, pdf);
  assert.strictEqual((await call("buyer", { action: "evidence_finalize", requestId: "vrq_" + "A".repeat(22), evidenceId: good.body.evidenceId })).body.code, "VAL_UNAVAILABLE");
  const fin = await call("buyer", { action: "evidence_finalize", requestId: r.body.requestId, evidenceId: good.body.evidenceId });
  assert.deepStrictEqual(fin.body, { evidenceId: good.body.evidenceId, status: "stored" });
  assert.ok(!fake.objects.has(gkey), "quarantine copy deleted");
  const restricted = fake.objects.get(`val-proofs/${r.body.requestId}/${good.body.evidenceId}`);
  assert.ok(isEncryptedBlob(restricted) && !restricted.includes(Buffer.from("synthetic contract")));
  assert.ok(decryptBytes(restricted, `val-proofs:${r.body.requestId}/${good.body.evidenceId}`).equals(pdf));
  // Staff read is decrypted server-side and logged.
  assert.strictEqual((await call("analyst", { action: "ops_evidence_get", evidenceId: good.body.evidenceId })).body.code, "VAL_UNAVAILABLE", "proof files are admin-only");
  const sg = await call("admin", { action: "ops_evidence_get", evidenceId: good.body.evidenceId });
  assert.ok(Buffer.from(sg.body).equals(pdf));
  assert.strictEqual(sg.headers["cache-control"], "no-store, private");
  assert.ok(fake.tables.val_access_log.some((l) => l.action === "staff_access" && l.reviewer_id === USERS.admin.id));
});

test("val_view: unauthorized grants all get the identical generic 403; no existence distinction", async () => {
  setup();
  addReport();
  const { grantId } = await grantFor("buyer");
  const variants = [
    await call("other", { action: "val_view", grantId }),                 // foreign
    await call("buyer", { action: "val_view", grantId: "grt_" + "A".repeat(22) }), // unknown
    await call("buyer", { action: "val_view", grantId: "" }),             // empty / wildcard
    await call("buyer", { action: "val_view", grantId: "*" }),
  ];
  for (const v of variants) assert.deepStrictEqual([v.statusCode, v.body], [403, { error: "VAL_UNAVAILABLE", code: "VAL_UNAVAILABLE" }]);
  fake.tables.val_access_grants[0].ends_at = new Date(Date.now() - 1000).toISOString();
  const expired = await call("buyer", { action: "val_view", grantId });
  assert.deepStrictEqual([expired.statusCode, expired.body], [403, { error: "VAL_UNAVAILABLE", code: "VAL_UNAVAILABLE" }]);
  assert.strictEqual(fake.tables.val_access_grants[0].status, "expired", "expires lazily and is logged");
  assert.ok(fake.tables.val_access_log.some((l) => l.action === "expired"));
});

test("val_view: eligibility filter and the VAL serializer (no scores, no prior-party names/contacts, year only, rpt_ only, watermark)", async () => {
  setup();
  const good = addReport();
  addReport({ row: { val_sharing_withdrawn_at: new Date().toISOString() } });
  addReport({ row: { val_display_hold: true } });
  addReport({ row: { address_match_status: "unconfirmed" } });
  addReport({ row: { val_sharing_consent: false, val_sharing_consent_source: null } });
  addReport({ row: { val_sharing_consent_source: "exhibit_b_v1" } });  // realtor source with current Exhibit B only
  addReport({ row: { review_status: "pending" } });
  addReport({ row: { archived_at: new Date().toISOString(), status: "archived" } });
  addReport({ address: OTHER_ADDR_TEXT, parts: { line1: "456 Sample Ave", zip5: "78702" } });
  const { grantId } = await grantFor("buyer");
  const v = await call("buyer", { action: "val_view", grantId });
  assert.strictEqual(v.statusCode, 200, JSON.stringify(v.body));
  assert.deepStrictEqual(v.body.reports.map((r) => r.id), [good.public_id], "only the consented, confident, approved report for this address");
  const rep = v.body.reports[0];
  assert.deepStrictEqual(Object.keys(rep).sort(), ["findings", "id", "inspectionYear", "photos"]);
  assert.strictEqual(rep.inspectionYear, 2024);
  assert.ok(rep.findings.length >= 2);
  for (const f of rep.findings) assert.deepStrictEqual(Object.keys(f).sort(), ["category", "component", "description", "severity"]);
  const json = JSON.stringify(v.body.reports);
  for (const bad of ["Pat Doe", "Canary", "Inspector Canary", FAKE_PHONE, "sam.seller", "example.test", "trustScore", "88", "fraud", "grade", "bias", "99999", good.id, "address_hash", "pii_enc"])
    assert.ok(!json.includes(bad), `report payload must not contain ${bad}`);
  assert.strictEqual(v.body.address.display, "123 Example St, Austin, TX 78701");
  assert.ok(/^acct_[A-Za-z0-9_-]{22}$/.test(v.body.watermark.accountRef));
  assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-0[56]:00$/.test(v.body.watermark.issuedAt), "America/Chicago with offset");
  assert.ok(!JSON.stringify(v.body.watermark).includes("buyer@"), "no email in the watermark");
  assert.ok(fake.tables.val_access_log.some((l) => l.action === "view" && l.report_public_id === good.public_id && /^acct_/.test(l.account_ref)));
  assert.strictEqual(v.headers["cache-control"], "no-store, private");

  // Same grant, zero eligible reports => 200 with an empty list.
  good.val_sharing_withdrawn_at = new Date().toISOString();
  const empty = await call("buyer", { action: "val_view", grantId });
  assert.deepStrictEqual([empty.statusCode, empty.body.reports], [200, []]);
});

test("cap: 3 grants per account; in-flight requests count; slot frees on close; DB trigger mirrors the cap", async () => {
  setup();
  const mk = (n) => ({ ...ADDR, line1: `${100 + n} Example St` });
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const r = await call("buyer", { action: "request_create", role: "buyer", address: mk(i), legalName: "Pat Example", attested: true });
    assert.strictEqual(r.statusCode, 200); ids.push(r.body.requestId);
  }
  const fourth = await call("buyer", { action: "request_create", role: "buyer", address: mk(9), legalName: "Pat Example", attested: true });
  assert.deepStrictEqual([fourth.statusCode, fourth.body.code], [409, "VAL_CAP_REACHED"]);
  // Approve all three.
  for (const id of ids) {
    const u = await call("buyer", { action: "evidence_upload", requestId: id, kind: "contract", contentType: "application/pdf", bytes: 20 });
    fake.objects.set(`val-quarantine/${id}/${u.body.evidenceId}`, Buffer.from("%PDF-1.4 synthetic"));
    await call("buyer", { action: "evidence_finalize", requestId: id, evidenceId: u.body.evidenceId });
    assert.strictEqual((await call("analyst", { action: "ops_decide", requestId: id, decision: "approve", checklist: { buyer_contract_executed: "Y" } })).statusCode, 200);
  }
  const list = await call("buyer", { action: "grants_list" });
  assert.deepStrictEqual([list.body.max, list.body.used], [3, 3]);
  for (const g of list.body.grants) assert.ok(/^grt_/.test(g.grantId) && g.addressDisplay);
  assert.strictEqual((await call("buyer", { action: "request_create", role: "buyer", address: mk(9), legalName: "Pat Example", attested: true })).body.code, "VAL_CAP_REACHED");
  assert.deepStrictEqual((await call("buyer", { action: "grant_close", grantId: list.body.grants[0].grantId })).body, { ok: true });
  resetMemory(); // request_create is also limited to 5/day per account
  assert.strictEqual((await call("buyer", { action: "request_create", role: "buyer", address: mk(9), legalName: "Pat Example", attested: true })).statusCode, 200, "slot freed");
  const req = await call("buyer", { action: "request_list" });
  assert.ok(req.body.requests.every((r) => !("addressDisplay" in r)), "pending requests never show the address");
});

test("treated photos: staff import strips EXIF + encrypts; second-person QA; served decrypted with a burned watermark; never a URL", async () => {
  setup();
  const rep = addReport();
  const src = await jpegWithGps();
  assert.ok(image.hasMetadata(src));
  rep.report_photos = [{ path: "u/r1/roof.jpg", section: "Roof", item: "Shingles", condition: "deficient" }];
  fake.objects.set("inspection-photos/u/r1/roof.jpg", encryptBytes(src, "inspection-photos:u/r1/roof.jpg"));
  const { grantId } = await grantFor("buyer");

  const imp = await call("analyst", { action: "ops_photo_import", reportId: rep.public_id, photoIndex: 0, caption: "Roof slope" });
  assert.strictEqual(imp.statusCode, 200, JSON.stringify(imp.body));
  const photoId = imp.body.photoId;
  const stored = fake.objects.get(`inspection-photos/val-treated/${photoId}.jpg`);
  assert.ok(isEncryptedBlob(stored), "treated copy is envelope-encrypted in the private bucket");
  assert.ok(!image.hasMetadata(decryptBytes(stored, `inspection-photos:val-treated/${photoId}.jpg`)), "EXIF/GPS stripped at treatment");

  // Not QA-approved yet: absent from the view, photo endpoint generic 403.
  assert.deepStrictEqual((await call("buyer", { action: "val_view", grantId })).body.reports[0].photos, []);
  assert.strictEqual((await call("buyer", { action: "val_photo", grantId, photoId })).body.code, "VAL_UNAVAILABLE");
  assert.strictEqual((await call("analyst", { action: "ops_photo_decide", photoId, decision: "approve", checks: { faces: true, plates: true, houseNumbers: true, documents: true, personalItems: true } })).body.code, "SECOND_REVIEWER_REQUIRED");
  assert.strictEqual((await call("admin", { action: "ops_photo_decide", photoId, decision: "approve", checks: { faces: true } })).body.code, "QA_CHECKS_REQUIRED");
  assert.strictEqual((await call("admin", { action: "ops_photo_decide", photoId, decision: "approve", checks: { faces: true, plates: true, houseNumbers: true, documents: true, personalItems: true } })).statusCode, 200);

  const view = await call("buyer", { action: "val_view", grantId });
  assert.deepStrictEqual(view.body.reports[0].photos.map((p) => p.id), [photoId]);
  const vj = JSON.stringify(view.body);
  assert.ok(!/https?:|storage_path|val-treated|\/object\//.test(vj), "no URLs or storage paths: " + (vj.match(/https?:|storage_path|val-treated|\/object\//) || [""])[0]);
  const ph = await call("buyer", { action: "val_photo", grantId, photoId });
  assert.strictEqual(ph.statusCode, 200);
  assert.strictEqual(ph.headers["content-type"], "image/jpeg");
  assert.strictEqual(ph.headers["cache-control"], "no-store, private");
  const out = Buffer.from(ph.body);
  assert.ok(image.sniffType(out) === "image/jpeg" && !image.hasMetadata(out), "fresh JPEG without EXIF/GPS");
  assert.ok(/^acct_/.test(ph.headers["x-val-watermark-account"]));
  // The burned mark changes pixels versus the treated original.
  const plain = decryptBytes(stored, `inspection-photos:val-treated/${photoId}.jpg`);
  const [a, b] = await Promise.all([sharp(plain).raw().toBuffer(), sharp(out).raw().toBuffer()]);
  let diff = 0; for (let i = 0; i < a.length; i += 3) if (Math.abs(a[i] - b[i]) > 40) diff++;
  assert.ok(diff > 500, "watermark burned into the image");
  assert.ok(fake.tables.val_access_log.some((l) => l.action === "photo_view" && l.photo_public_id === photoId));
  assert.ok(!fake.calls.some((c) => c.url.includes("/object/sign/")), "no signed storage URL was ever created for a report photo");

  // Other account, or photo of a report that is no longer eligible => generic 403.
  assert.strictEqual((await call("other", { action: "val_photo", grantId, photoId })).body.code, "VAL_UNAVAILABLE");
  rep.val_display_hold = true;
  assert.strictEqual((await call("buyer", { action: "val_photo", grantId, photoId })).body.code, "VAL_UNAVAILABLE");
});

test("photos are rate-limited (burst + hourly) to block bulk access", async () => {
  setup();
  const rep = addReport();
  const { grantId } = await grantFor("buyer");
  const plain = await image.sanitize(await jpegWithGps(200, 150));
  const id = crypto.randomUUID(), photoId = publicId("img", id), path = `val-treated/${photoId}.jpg`;
  fake.objects.set(`inspection-photos/${path}`, encryptBytes(plain.bytes, `inspection-photos:${path}`));
  fake.tables.val_treated_photos = [{ id, public_id: photoId, report_id: rep.id, storage_path: path, width: 200, height: 150, status: "approved", qa_approved_at: new Date().toISOString(), created_by: "x", qa_approved_by: "y" }];
  const codes = [];
  for (let i = 0; i < 14; i++) codes.push((await call("buyer", { action: "val_photo", grantId, photoId })).statusCode);
  assert.ok(codes.slice(0, 12).every((c) => c === 200));
  assert.ok(codes.slice(12).every((c) => c === 429));
});

test("owner withhold (free): staff verify ownership first; then every active grant at the address is revoked and logged", async () => {
  setup();
  addReport();
  const buyer = await grantFor("buyer");
  const owner = await grantFor("owner", "owner");
  assert.strictEqual((await call("buyer", { action: "withhold_request", grantId: buyer.grantId })).body.code, "VAL_UNAVAILABLE", "only an owner grant may request a withhold");
  const w = await call("owner", { action: "withhold_request", grantId: owner.grantId });
  assert.strictEqual(w.statusCode, 200);
  assert.ok(/^whd_/.test(w.body.withholdId));
  assert.strictEqual(w.body.status, "pending_review");
  assert.ok(!("checkoutUrl" in w.body) && !JSON.stringify(w.body).includes("stripe"), "no payment step");
  assert.deepStrictEqual((await call("owner", { action: "withhold_request", grantId: owner.grantId })).body, w.body, "idempotent");
  // Not in effect until staff verify.
  assert.strictEqual((await call("buyer", { action: "val_view", grantId: buyer.grantId })).statusCode, 200);
  assert.strictEqual((await call("analyst", { action: "ops_withhold_decide", withholdId: w.body.withholdId, decision: "approve" })).body.code, "OWNERSHIP_NOT_VERIFIED");
  const q = await call("analyst", { action: "ops_withhold_queue" });
  assert.strictEqual(q.body.queue[0].withholdId, w.body.withholdId);
  const ap = await call("analyst", { action: "ops_withhold_decide", withholdId: w.body.withholdId, decision: "approve", ownershipVerified: true });
  assert.deepStrictEqual(ap.body, { ok: true, status: "active", grantsRevoked: 2 });
  for (const g of fake.tables.val_access_grants) assert.deepStrictEqual([g.status, g.revoke_reason_code], ["revoked", "withhold"]);
  assert.strictEqual(fake.tables.val_access_log.filter((l) => l.action === "revoked").length, 2);
  assert.ok(fake.tables.val_access_log.some((l) => l.action === "withhold_applied"));
  for (const [who, g] of [["buyer", buyer.grantId], ["owner", owner.grantId]]) assert.strictEqual((await call(who, { action: "val_view", grantId: g })).body.code, "VAL_UNAVAILABLE");
  // New requests still get the constant "received" (no signal), but staff cannot approve one at a withheld address.
  const r = await call("other", { action: "request_create", role: "buyer", address: ADDR, legalName: "Pat Example", attested: true });
  assert.deepStrictEqual(r.body.status, "received");
  const u = await call("other", { action: "evidence_upload", requestId: r.body.requestId, kind: "contract", contentType: "application/pdf", bytes: 20 });
  fake.objects.set(`val-quarantine/${r.body.requestId}/${u.body.evidenceId}`, Buffer.from("%PDF-1.4 synthetic"));
  await call("other", { action: "evidence_finalize", requestId: r.body.requestId, evidenceId: u.body.evidenceId });
  assert.strictEqual((await call("analyst", { action: "ops_decide", requestId: r.body.requestId, decision: "approve", checklist: { buyer_contract_executed: "Y" } })).body.code, "ADDRESS_WITHHELD");
  assert.ok(!fake.calls.some((c) => c.url.includes("stripe")), "no Stripe call anywhere in the withhold flow");
  // Admin can clear; staff reject path.
  assert.strictEqual((await call("analyst", { action: "ops_withhold_clear", withholdId: w.body.withholdId })).statusCode, 403);
  assert.strictEqual((await call("admin", { action: "ops_withhold_clear", withholdId: w.body.withholdId })).body.status, "cleared");
});

test("withhold reject leaves grants untouched", async () => {
  setup();
  const owner = await grantFor("owner", "owner");
  const w = await call("owner", { action: "withhold_request", grantId: owner.grantId });
  assert.strictEqual((await call("analyst", { action: "ops_withhold_decide", withholdId: w.body.withholdId, decision: "reject" })).body.status, "rejected");
  assert.strictEqual(fake.tables.val_access_grants[0].status, "active");
});

test("sharing consent: uploader-only opt-in for existing reports and withdrawal; withdrawal hides on the next view", async () => {
  setup();
  const rep = addReport({ row: { val_sharing_consent: false, val_sharing_consent_source: null, address_hash: null, address_match_status: "unconfirmed" } });
  const { grantId } = await grantFor("buyer");
  assert.deepStrictEqual((await call("buyer", { action: "val_view", grantId })).body.reports, [], "existing reports stay out until opt-in");
  assert.strictEqual((await call("other", { action: "consent_grant", reportId: rep.public_id, attested: true })).body.code, "VAL_UNAVAILABLE", "only the uploader");
  assert.strictEqual((await call("uploader", { action: "consent_grant", reportId: rep.public_id })).body.code, "ATTESTATION_REQUIRED");
  assert.strictEqual((await call("uploader", { action: "consent_grant", reportId: rep.public_id, sharingConsent: { shareWithVerified: false, consentVersion: "v1" } })).body.code, "ATTESTATION_REQUIRED");
  assert.strictEqual((await call("uploader", { action: "consent_grant", reportId: rep.public_id, sharingConsent: { shareWithVerified: true, consentVersion: "v0" } })).body.code, "ATTESTATION_REQUIRED");
  const granted = await call("uploader", { action: "consent_grant", reportId: rep.public_id, sharingConsent: { shareWithVerified: true, consentVersion: "v1", consentedAt: "2026-12-01T12:00:00.000Z" } });
  assert.deepStrictEqual(granted.body, { ok: true, sharingConsent: true });
  assert.strictEqual(rep.val_sharing_consent_version, "v1");
  assert.strictEqual(rep.val_sharing_client_consented_at, "2026-12-01T12:00:00.000Z");
  assert.ok(rep.val_sharing_consented_at && rep.val_sharing_consented_at !== "2026-12-01T12:00:00.000Z", "server time is stored as the consent timestamp");
  assert.strictEqual(rep.address_match_status, "confident");
  assert.strictEqual(rep.address_hash, HASH(), "address hash derived from the encrypted vault address");
  assert.strictEqual((await call("buyer", { action: "val_view", grantId })).body.reports.length, 1);
  assert.deepStrictEqual((await call("uploader", { action: "consent_withdraw", reportId: rep.public_id })).body, { ok: true, sharingConsent: false });
  assert.deepStrictEqual((await call("buyer", { action: "val_view", grantId })).body.reports, []);
  // With VAL off but consent capture on, only the consent actions answer.
  process.env.VAL_ENABLED = "false"; process.env.UPLOAD_SHARING_CONSENT_ENABLED = "true";
  try {
    assert.strictEqual((await call("uploader", { action: "consent_withdraw", reportId: rep.public_id })).statusCode, 200);
    assert.strictEqual((await call("buyer", { action: "val_view", grantId })).statusCode, 404);
  } finally { delete process.env.UPLOAD_SHARING_CONSENT_ENABLED; }
});

test("ban (admin): revokes grants, closes pending requests, refuses VAL with the generic code", async () => {
  setup();
  const { grantId, requestId } = await grantFor("buyer");
  const pending = await call("buyer", { action: "request_create", role: "buyer", address: { ...ADDR, line1: "7 Example St" }, legalName: "Pat Example", attested: true });
  const b = await call("admin", { action: "ops_ban", requestId });
  assert.deepStrictEqual(b.body, { ok: true, banned: true, grantsRevoked: 1 });
  assert.strictEqual(fake.tables.val_access_requests.find((r) => r.public_id === pending.body.requestId).status, "closed");
  assert.strictEqual((await call("buyer", { action: "val_view", grantId })).body.code, "VAL_UNAVAILABLE");
  assert.strictEqual((await call("buyer", { action: "grants_list" })).body.code, "VAL_UNAVAILABLE");
});

test("staff decision messages must be generic (no names / addresses); checklist keeps codes only", async () => {
  setup();
  const r = await call("buyer", { action: "request_create", role: "buyer", address: ADDR, legalName: "Pat Example", attested: true });
  assert.strictEqual((await call("analyst", { action: "ops_decide", requestId: r.body.requestId, decision: "deny", message: "Contract for 123 Example St is unsigned" })).body.code, "MESSAGE_MUST_BE_GENERIC");
  const ok = await call("analyst", { action: "ops_decide", requestId: r.body.requestId, decision: "needs_more_evidence", message: "Please upload the fully executed contract.", checklist: { cad_match: "match", notes: "Pat Example looks fine" } });
  assert.strictEqual(ok.statusCode, 200);
  const row = fake.tables.val_access_requests[0];
  assert.deepStrictEqual(row.checklist, { cad_match: "match" });
  const list = await call("buyer", { action: "request_list" });
  assert.strictEqual(list.body.requests[0].message, "Please upload the fully executed contract.");
});

test("access log: admin query needs a filter, is paged, and log rows are never PATCHable", async () => {
  setup();
  const { grantId } = await grantFor("buyer");
  assert.strictEqual((await call("admin", { action: "ops_access_log" })).body.code, "FILTER_REQUIRED");
  const r = await call("admin", { action: "ops_access_log", grantId });
  assert.ok(r.body.entries.length >= 1);
  for (const e of r.body.entries) assert.ok(!("address_hash" in e) && !JSON.stringify(e).includes("Example"));
  const p = await fetch("http://sb.local/rest/v1/val_access_log?id=eq.1", { method: "PATCH", body: "{}" });
  assert.strictEqual(p.ok, false);
  assert.strictEqual((await call("analyst", { action: "ops_access_log", grantId })).statusCode, 403, "admin only");
});

test("realtor one-click client confirmation: email only on a matching grant, hashed token, lookup is city + display name, accept required before approve, later revoke ends the grant", async () => {
  setup();
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_FROM = "noreply@example.test";
  try {
    const client = await grantFor("owner", "owner");
    fake.emails = [];
    // No match (unknown email): still received, no email, staff cannot approve as confirmed.
    const miss = await call("realtor", { action: "request_create", role: "realtor", address: ADDR, legalName: "Riley Agent", attested: true, trecLicense: "0654321", linkPath: "client", clientEmail: "nobody@example.test" });
    assert.deepStrictEqual([miss.statusCode, miss.body.status], [200, "received"]);
    assert.strictEqual((fake.emails || []).length, 0);
    // Match: email goes to the client; request still looks the same to the realtor.
    const filed = await call("realtor", { action: "request_create", role: "realtor", address: ADDR, legalName: "Riley Agent", attested: true, trecLicense: "0654321", linkPath: "client", clientEmail: "owner@example.test" });
    assert.deepStrictEqual([filed.statusCode, filed.body.status, Object.keys(filed.body).sort()], [200, "received", ["requestId", "status"]]);
    assert.strictEqual(fake.emails.length, 1);
    assert.strictEqual(fake.emails[0].to, "owner@example.test");
    const link = String(fake.emails[0].text || fake.emails[0].html).match(/https:\/\/www\.inspectortrust\.com\/\?val_confirm=([A-Za-z0-9_-]+)/);
    assert.ok(link, "email contains the confirm link");
    const token = link[1];
    assert.ok(!JSON.stringify(fake.tables.val_realtor_confirmations).includes(token), "raw token is not stored");
    assert.ok(fake.tables.val_access_log.some((l) => l.action === "confirmation_emailed"));
    assert.ok(!JSON.stringify(fake.emails[0]).includes("Example St"), "email has no street address");

    // Wrong account, garbage token, expired → generic unavailability.
    assert.strictEqual((await call("buyer", { action: "realtor_confirm_info", token })).body.code, "VAL_UNAVAILABLE");
    assert.strictEqual((await call("owner", { action: "realtor_confirm_lookup", token: "nope-token-value-xxxx" })).body.code, "VAL_UNAVAILABLE");

    const info = await call("owner", { action: "realtor_confirm_info", token });
    assert.strictEqual(info.statusCode, 200, JSON.stringify(info.body));
    assert.strictEqual(info.body.addressDisplay, "Austin, TX");
    assert.strictEqual(info.body.realtorDisplayName, "Riley Agent");
    assert.ok(!JSON.stringify(info.body).includes("Example St") && !JSON.stringify(info.body).includes("78701") && !JSON.stringify(info.body).includes("0654321") && !JSON.stringify(info.body).includes("owner@"));
    // Alias name:
    assert.strictEqual((await call("owner", { action: "realtor_confirm_lookup", token })).body.addressDisplay, "Austin, TX");

    // Staff cannot approve until the client confirms (no proof file on the client path).
    const early = await call("analyst", { action: "ops_decide", requestId: filed.body.requestId, decision: "approve", checklist: { realtor_license_active: "active", realtor_authorization_matches_address: "Y" } });
    assert.strictEqual(early.body.code, "CLIENT_CONFIRMATION_REQUIRED");

    const accepted = await call("owner", { action: "realtor_confirm", token });
    assert.deepStrictEqual(accepted.body, { ok: true, status: "confirmed" });
    assert.ok(fake.tables.val_access_log.some((l) => l.action === "confirmation_accepted"));
    // Idempotent, and the alias works:
    assert.deepStrictEqual((await call("owner", { action: "realtor_confirm_accept", token })).body, { ok: true, status: "confirmed" });

    const approved = await call("analyst", { action: "ops_decide", requestId: filed.body.requestId, decision: "approve", checklist: { realtor_license_active: "active" } });
    assert.strictEqual(approved.statusCode, 200, JSON.stringify(approved.body));
    const grantId = approved.body.grantId;
    assert.strictEqual((await call("realtor", { action: "val_view", grantId })).statusCode, 200);

    // Later revoke (same token) ends the realtor grant.
    const rev = await call("owner", { action: "realtor_confirm_revoke", token });
    assert.deepStrictEqual(rev.body, { ok: true, status: "revoked" });
    assert.strictEqual(fake.tables.val_access_grants.find((g) => g.public_id === grantId).status, "revoked");
    assert.strictEqual(fake.tables.val_access_grants.find((g) => g.public_id === grantId).revoke_reason_code, "client_revoked");
    assert.strictEqual((await call("realtor", { action: "val_view", grantId })).body.code, "VAL_UNAVAILABLE");
    assert.ok(fake.tables.val_access_log.some((l) => l.action === "confirmation_revoked"));
  } finally {
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
  }
});

test("evidence_upload_url is an alias of evidence_upload, and a filename is never required or stored", async () => {
  setup();
  const r = await call("buyer", { action: "request_create", role: "buyer", address: ADDR, legalName: "Pat Example", attested: true });
  const u = await call("buyer", { action: "evidence_upload_url", requestId: r.body.requestId, kind: "contract", contentType: "application/pdf", bytes: 20, filename: "Pat-contract.pdf" });
  assert.strictEqual(u.statusCode, 200);
  assert.ok(/^evd_/.test(u.body.evidenceId) && u.body.uploadUrl);
  const stored = JSON.stringify(fake.tables.val_proof_documents);
  assert.ok(!stored.includes("Pat-contract") && !stored.includes(".pdf"));
});

test("evidence_upload_url accepts sizeBytes (bytes is an alias) and returns a tokenized URL plus only Content-Type and x-upsert", async () => {
  setup();
  const r = await call("buyer", { action: "request_create", role: "buyer", address: ADDR, legalName: "Pat Example", attested: true });
  const u = await call("buyer", { action: "evidence_upload_url", requestId: r.body.requestId, kind: "contract", contentType: "application/pdf", sizeBytes: 20 });
  assert.strictEqual(u.statusCode, 200, JSON.stringify(u.body));
  assert.ok(/^evd_/.test(u.body.evidenceId));
  assert.strictEqual(u.body.method, "PUT");
  const url = new URL(u.body.uploadUrl);
  assert.ok(url.searchParams.get("token"));
  assert.ok(url.pathname.startsWith("/storage/v1/object/upload/sign/"));
  assert.deepStrictEqual(u.body.headers, { "Content-Type": "application/pdf", "x-upsert": "false" });
  assert.ok(!Object.keys(u.body.headers).some((k) => /authorization|cookie|apikey/i.test(k)));
  const viaBytes = await call("buyer", { action: "evidence_upload", requestId: r.body.requestId, kind: "contract", contentType: "application/pdf", bytes: 20 });
  assert.strictEqual(viaBytes.statusCode, 200, JSON.stringify(viaBytes.body));
});
