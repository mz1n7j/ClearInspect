// Verified address lookup (VAL) + upload sharing consent. Fictional data only.
// Run: node --test test/val.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");
const load = (f) => import(pathToFileURL(path.join(SRC, f)).href);

const RPT = "rpt_" + "A".repeat(22);
const GRT = "grt_" + "B".repeat(22);
const VRQ = "vrq_" + "C".repeat(22);
const IMG = "img_" + "D".repeat(22);
const EVD = "evd_" + "E".repeat(22);
const ACCT = "acct_" + "F".repeat(22);
const FAKE_ADDR = "123 Example St, Austin, TX 78701";

const goodView = (over = {}) => ({
  address: { display: FAKE_ADDR, line1: "123 Example St", city: "Austin", state: "TX", zip5: "78701" },
  reports: [{
    id: RPT, inspectionYear: 2024,
    findings: [{ component: "Roof", category: "Structure", severity: "major", description: "Flashing is loose near the chimney." }],
    photos: [{ id: IMG, width: 1200, height: 800, caption: null }],
  }],
  watermark: { accountRef: ACCT, issuedAt: "2026-12-04T22:47:00-06:00", issuedAtUtc: "2026-12-05T04:47:00Z", notice: "Confidential. For the verified user only. No redistribution." },
  ...over,
});

// ── flags ─────────────────────────────────────────────────────────────
test("config: the three VAL flags exist, are default-off build-time constants (direct === \"true\", no String())", () => {
  const cfg = read("config.js");
  for (const [name, env] of [["VAL_ENABLED", "VITE_VAL_ENABLED"], ["UPLOAD_SHARING_CONSENT_ENABLED", "VITE_UPLOAD_SHARING_CONSENT_ENABLED"], ["VAL_PDF_ENABLED", "VITE_VAL_PDF_ENABLED"]]) {
    assert.match(cfg, new RegExp(`export const ${name} = import\\.meta\\.env\\.${env} === "true";`), name);
  }
});

test("App.jsx gates the VAL chunk, nav, view and consent on the build-time flags", () => {
  const app = read("App.jsx");
  assert.match(app, /const ValViews = VAL_ENABLED \? lazy\(\(\) => import\("\.\/valViews"\)\) : null;/);
  assert.match(app, /VAL_ENABLED&&session\?\[\["val","Verified properties"\]\]:\[\]/);
  assert.match(app, /\{VAL_ENABLED&&view==="val"&&/);
  assert.equal((app.match(/UPLOAD_SHARING_CONSENT_ENABLED&&<SharingConsentField/g) || []).length, 2);
  assert.equal((app.match(/withSharingConsent\(\{mode:"analyze"/g) || []).length, 2);
  // the main chunk imports nothing else from the VAL files
  assert.doesNotMatch(app, /from "\.\/val(Data|Copy|Watermark|Views)/);
  assert.doesNotMatch(app, /import ValViews/);
});

// ── ids and forms ─────────────────────────────────────────────────────
test("id validators accept only the expected prefixes", async () => {
  const d = await load("valData.mjs");
  assert.ok(d.isGrtId(GRT) && d.isVrqId(VRQ) && d.isImgId(IMG) && d.isEvdId(EVD) && d.isAcctId(ACCT) && d.isRptId(RPT));
  assert.equal(d.isGrtId(VRQ), false);
  assert.equal(d.isGrtId("grt_short"), false);
  assert.equal(d.isGrtId("3f2b8c1e-6a4d-4f5e-9a3b-0c1d2e3f4a5b"), false);
  assert.equal(d.isAcctId("user@example.com"), false);
  assert.equal(d.isRptId("rpt_short"), false);
});

test("evidence rules: pdf/jpeg/png/webp only, 10 MB cap, 5 per kind", async () => {
  const d = await load("valData.mjs");
  assert.equal(d.evidenceRejection({ type: "application/pdf", size: 1000 }), null);
  assert.equal(d.evidenceRejection({ type: "image/webp", size: 1000 }), null);
  assert.equal(d.evidenceRejection({ type: "image/gif", size: 1000 }), "type");
  assert.equal(d.evidenceRejection({ type: "", size: 1000 }), "type");
  assert.equal(d.evidenceRejection({ type: "application/zip", size: 1000 }), "type");
  assert.equal(d.evidenceRejection({ type: "image/png", size: 0 }), "empty");
  assert.equal(d.evidenceRejection({ type: "image/png", size: 10 * 1024 * 1024 }), null);
  assert.equal(d.evidenceRejection({ type: "image/png", size: 10 * 1024 * 1024 + 1 }), "size");
  assert.equal(d.evidenceRejection({ type: "image/png", size: 5 }, 10), "count");
  assert.equal(d.evidenceRejection({ type: "image/png", size: 5 }, 9), null);
  assert.equal(d.evidenceRejection({ type: "image/png", size: 100 }, 0, 50), "size", "honors a tighter maxBytes");
});

test("request form: realtor needs a TREC license AND an address-link path; license alone cannot be submitted", async () => {
  const d = await load("valData.mjs");
  const base = { ...d.emptyRequestForm(), role: "realtor", line1: "123 Example St", city: "Austin", state: "TX", zip5: "78701", legalName: "Pat Example", attested: true };
  const auth = { realtor_authorization: [{ type: "application/pdf", size: 5 }] };
  let e = d.validateRequestForm({ ...base, trecLicense: "123456" }, auth);
  assert.ok(e.linkPath, "link path required");
  e = d.validateRequestForm({ ...base, trecLicense: "123456", linkPath: "listing_agreement" }, auth);
  assert.deepEqual(e, {});
  e = d.validateRequestForm({ ...base, trecLicense: "123456", linkPath: "contract" }, {});
  assert.ok(e.evidence, "realtor needs written authorization evidence");
  e = d.validateRequestForm({ ...base, trecLicense: "123456", linkPath: "contract" }, auth);
  assert.deepEqual(e, {});
  e = d.validateRequestForm({ ...base, trecLicense: "12", linkPath: "client_authorization" }, auth);
  assert.ok(e.trecLicense, "TREC must be 4 to 10 digits");
  e = d.validateRequestForm({ ...base, trecLicense: "TREC-123456", linkPath: "buyer_representation" }, auth);
  assert.deepEqual(e, {}, "punctuation is stripped from the license");
  e = d.validateRequestForm({ ...base, trecLicense: "123456", linkPath: "listing" }, auth);
  assert.ok(e.linkPath, "legacy listing path is rejected");
  e = d.validateRequestForm({ ...base, trecLicense: "123456", linkPath: "client_authorization", attested: false }, auth);
  assert.ok(e.attest);
});

test("request form: owner needs proof (and authority for an entity); buyer needs the contract; state and ZIP5 are strict", async () => {
  const d = await load("valData.mjs");
  const base = { ...d.emptyRequestForm(), line1: "123 Example St", city: "Austin", state: "TX", zip5: "78701", legalName: "Pat Example", attested: true };
  assert.ok(d.validateRequestForm({ ...base, role: "owner" }, {}).evidence);
  assert.deepEqual(d.validateRequestForm({ ...base, role: "owner" }, { ownership_proof: [{}] }), {});
  assert.ok(d.validateRequestForm({ ...base, role: "owner", entityName: "Example LLC" }, { ownership_proof: [{}] }).evidence);
  assert.deepEqual(d.validateRequestForm({ ...base, role: "owner", entityName: "Example LLC" }, { ownership_proof: [{}], authority_doc: [{}] }), {});
  assert.ok(d.validateRequestForm({ ...base, role: "buyer" }, {}).evidence);
  assert.deepEqual(d.validateRequestForm({ ...base, role: "buyer" }, { executed_contract: [{}] }), {});
  assert.ok(d.validateRequestForm({ ...base, role: "buyer", closingDate: "not-a-date" }, { executed_contract: [{}] }).closingDate);
  assert.deepEqual(d.validateRequestForm({ ...base, role: "buyer", closingDate: "2026-08-01" }, { executed_contract: [{}] }), {});
  assert.ok(d.validateRequestForm({ ...base, role: "uploader" }, {}).role, "the uploader role is not a grant role");
  assert.ok(d.validateRequestForm({ ...base, role: "owner", state: "Texas" }, { proof: [{}] }).state);
  assert.ok(d.validateRequestForm({ ...base, role: "owner", zip5: "7870" }, { proof: [{}] }).zip5);
});

test("buildRequestBody sends only the fields for the role and no files or file names", async () => {
  const d = await load("valData.mjs");
  const owner = d.buildRequestBody({ ...d.emptyRequestForm(), role: "owner", line1: " 123 Example St ", unit: "", city: "Austin", state: "tx", zip5: "78701", legalName: "Pat Example", trecLicense: "999999", attested: true });
  assert.deepEqual(Object.keys(owner).sort(), ["action", "address", "attested", "legalName", "role"]);
  assert.equal(owner.address.state, "TX");
  assert.equal(owner.address.line1, "123 Example St");
  const realtor = d.buildRequestBody({ ...d.emptyRequestForm(), role: "realtor", line1: "1 A St", city: "Austin", state: "TX", zip5: "78701", legalName: "Pat Example", trecLicense: "TREC-123456", linkPath: "client_authorization", attested: true });
  assert.equal(realtor.linkPath, "client_authorization");
  assert.equal(realtor.trecLicense, "123456");
  assert.equal("listingRef" in realtor, false);
  assert.equal("clientEmail" in realtor, false);
  const buyer = d.buildRequestBody({ ...d.emptyRequestForm(), role: "buyer", line1: "1 A St", city: "Austin", state: "TX", zip5: "78701", legalName: "Pat Example", closingDate: "2026-08-01", attested: true });
  assert.equal(buyer.closingDate, "2026-08-01");
});

// ── network layer ─────────────────────────────────────────────────────
test("valFetchInit: POST, Bearer, no-store, address only ever in the body, URL has no query", async () => {
  const d = await load("valData.mjs");
  const calls = [];
  const fake = async (url, init) => { calls.push([url, init]); return { ok: true, status: 200, json: async () => ({ ok: 1 }) }; };
  await d.callVal("tok", d.buildRequestBody({ ...d.emptyRequestForm(), role: "owner", line1: "123 Example St", city: "Austin", state: "TX", zip5: "78701", legalName: "Pat Example", attested: true }), fake);
  const [url, init] = calls[0];
  assert.equal(url, "/api/val");
  assert.equal(init.method, "POST");
  assert.equal(init.cache, "no-store");
  assert.equal(init.headers.Authorization, "Bearer tok");
  assert.doesNotMatch(url, /[?#]/);
  assert.equal(init.referrerPolicy, "no-referrer");
});

test("403 and 404 map to ONE generic error; 401 is auth; 429 is rate; unconfirmed email is its own kind", async () => {
  const d = await load("valData.mjs");
  assert.equal(d.mapValError(403, "VAL_UNAVAILABLE"), "unavailable");
  assert.equal(d.mapValError(404, "VAL_UNAVAILABLE"), "unavailable");
  assert.equal(d.mapValError(403), d.mapValError(404));
  assert.equal(d.mapValError(401), "auth");
  assert.equal(d.mapValError(429), "rate");
  assert.equal(d.mapValError(403, "EMAIL_UNCONFIRMED"), "email");
  assert.equal(d.mapValError(409, "VAL_CAP_REACHED"), "cap");
  assert.equal(d.mapValError(429, "RATE_LIMITED"), "rate");
  assert.equal(d.mapValError(410, "UPLOAD_EXPIRED"), "expired");
  assert.equal(d.mapValError(410), "expired");
  assert.equal(d.mapValError(422, "EVIDENCE_REJECTED"), "rejected");
  assert.equal(d.mapValError(500), "error");
  const fake = async () => ({ ok: false, status: 403, json: async () => ({ code: "VAL_UNAVAILABLE", message: "secret detail", address: FAKE_ADDR }) });
  const r = await d.callVal("tok", { action: "val_view", grantId: GRT }, fake);
  assert.deepEqual(r, { ok: false, kind: "unavailable", status: 403, data: null });
});

test("normalizeValView keeps the allowlist and drops planted keys (scores, originals, names, emails)", async () => {
  const d = await load("valData.mjs");
  const dirty = goodView({ internalId: "uuid", inspectorName: "Inspector A", trust_score: 91 });
  dirty.reports[0].original_url = "https://example.com/original.pdf";
  dirty.reports[0].clientName = "Pat Buyer";
  dirty.reports[0].inspector_grade = "A";
  dirty.reports[0].fraud_risk = "high";
  dirty.reports[0].findings[0].reviewerEmail = "pat@example.com";
  dirty.reports[0].photos[0].storagePath = "private/x.jpg";
  dirty.address.secretNote = "do not keep";
  const v = d.normalizeValView(dirty);
  const text = JSON.stringify(v);
  for (const bad of ["Inspector A", "original", "Pat Buyer", "grade", "fraud", "pat@example.com", "storagePath", "private/x.jpg", "secretNote", "internalId", "inspectorName", "trust_score"]) assert.ok(!text.includes(bad), bad);
  assert.deepEqual(Object.keys(v).sort(), ["address", "reports", "watermark"]);
  assert.deepEqual(Object.keys(v.address).sort(), ["city", "display", "line1", "state", "unit", "zip5"]);
  assert.deepEqual(Object.keys(v.reports[0]).sort(), ["findings", "id", "inspectionYear", "photos"]);
  assert.deepEqual(Object.keys(v.reports[0].findings[0]).sort(), ["category", "component", "description", "severity"]);
  assert.deepEqual(Object.keys(v.reports[0].photos[0]).sort(), ["caption", "height", "id", "width"]);
  assert.equal(v.reports[0].inspectionYear, 2024);
  assert.equal(v.watermark.notice, "Confidential. For the verified user only. No redistribution.");
  assert.equal(v.watermark.accountRef, ACCT);
});

test("normalizeValView fails closed without a valid acct_ watermark, drops bad ids, and allows empty reports", async () => {
  const d = await load("valData.mjs");
  assert.equal(d.normalizeValView(goodView({ watermark: { accountRef: "user@example.com" } })), null);
  assert.equal(d.normalizeValView(goodView({ watermark: undefined })), null);
  assert.equal(d.normalizeValView(null), null);
  const v = d.normalizeValView(goodView({ reports: [{ id: "3f2b8c1e-6a4d-4f5e-9a3b-0c1d2e3f4a5b", findings: [] }] }));
  assert.deepEqual(v.reports, []);
  assert.deepEqual(d.normalizeValView(goodView({ reports: [] })).reports, []);
});

test("grants and requests: only valid ids and statuses survive; no address on request rows", async () => {
  const d = await load("valData.mjs");
  const g = d.normalizeGrants({ max: 3, used: 2, grants: [{ grantId: GRT, role: "owner", addressDisplay: FAKE_ADDR, status: "active", endsAt: null }, { grantId: "bad", addressDisplay: "x" }, { grantId: GRT, role: "buyer", addressDisplay: "9 Other St", status: "revoked" }] });
  assert.equal(g.grants.length, 1);
  assert.equal(g.max, 3); assert.equal(g.used, 2);
  const r = d.normalizeRequests([{ requestId: VRQ, role: "buyer", status: "needs_more_evidence", updatedAt: "2026-12-01", message: "Please add the full contract.", addressDisplay: FAKE_ADDR }, { requestId: "x", status: "received" }, { requestId: VRQ, status: "weird" }]);
  assert.equal(r.length, 1);
  assert.equal("addressDisplay" in r[0], false);
  assert.equal(JSON.stringify(r).includes(FAKE_ADDR), false);
});

test("evidence upload: evidence_upload_url, returned method and headers on PUT, sizeBytes, then finalize; file name never sent; foreign hosts refused", async () => {
  const d = await load("valData.mjs");
  assert.equal(d.isAllowedUploadUrl("https://exampleproject.supabase.co/storage/v1/object/upload/sign/q/evd_x?token=t"), true);
  assert.equal(d.isAllowedUploadUrl("http://exampleproject.supabase.co/storage/v1/object/upload/sign/q/x"), false);
  assert.equal(d.isAllowedUploadUrl("https://evil.example.com/storage/v1/x"), false);
  assert.equal(d.isAllowedUploadUrl("https://exampleproject.supabase.co.evil.com/storage/v1/x"), false);
  assert.equal(d.isAllowedUploadUrl("https://u:p@exampleproject.supabase.co/storage/v1/x"), false);
  assert.equal(d.isAllowedUploadUrl("not a url"), false);
  const signed = "https://exampleproject.supabase.co/storage/v1/object/upload/sign/q/" + EVD + "?token=t";
  const issueBody = {
    evidenceId: EVD, uploadUrl: signed, method: "PUT",
    headers: { "Content-Type": "application/pdf", "x-upsert": "false", Authorization: "Bearer leaked", Cookie: "x=1" },
    expiresAt: "2099-01-01T00:00:00Z", maxBytes: 10 * 1024 * 1024,
  };
  const calls = [];
  const fake = async (url, init) => {
    calls.push([url, init]);
    if (url === "/api/val") {
      const b = JSON.parse(init.body);
      if (b.action === "evidence_upload_url") return { ok: true, status: 200, json: async () => issueBody };
      return { ok: true, status: 200, json: async () => ({ evidenceId: EVD, status: "stored" }) };
    }
    return { ok: true, status: 200 };
  };
  const file = { name: "Pat-Example-Deed.pdf", type: "application/pdf", size: 2048 };
  const r = await d.uploadEvidence("tok", VRQ, "ownership_proof", file, fake);
  assert.equal(r.ok, true);
  assert.equal(calls.length, 3);
  const issue = JSON.parse(calls[0][1].body);
  assert.deepEqual(issue, { action: "evidence_upload_url", requestId: VRQ, kind: "ownership_proof", contentType: "application/pdf", sizeBytes: 2048 });
  assert.equal(JSON.stringify(calls.map((c) => (typeof c[1].body === "string" ? c[1].body : ""))).includes("Pat-Example"), false);
  assert.equal(calls[1][1].method, "PUT");
  assert.equal(calls[1][1].body, file);
  assert.equal(calls[1][1].credentials, "omit");
  assert.equal(calls[1][1].referrerPolicy, "no-referrer");
  assert.equal(calls[1][1].headers.Authorization, undefined, "the bearer token never goes to the storage host");
  assert.equal(calls[1][1].headers.Cookie, undefined);
  assert.deepEqual(calls[1][1].headers, { "Content-Type": "application/pdf", "x-upsert": "false" });
  assert.deepEqual(JSON.parse(calls[2][1].body), { action: "evidence_finalize", requestId: VRQ, evidenceId: EVD });
  const none = [];
  const bad = await d.uploadEvidence("tok", VRQ, "ownership_proof", { type: "image/gif", size: 5 }, async (...a) => { none.push(a); });
  assert.equal(bad.ok, false); assert.equal(none.length, 0);
  const sent = [];
  const evil = await d.uploadEvidence("tok", VRQ, "ownership_proof", file, async (url, init) => { sent.push(url); return { ok: true, status: 200, json: async () => ({ ...issueBody, uploadUrl: "https://evil.example.com/storage/v1/x" }) }; });
  assert.equal(evil.ok, false); assert.deepEqual(sent, ["/api/val"]);
  // respect maxBytes from the issue response
  const oversized = await d.uploadEvidence("tok", VRQ, "ownership_proof", file, async () => ({ ok: true, status: 200, json: async () => ({ ...issueBody, maxBytes: 100 }) }));
  assert.equal(oversized.ok, false);
  // an expired finalize window never PUTs
  const putCalls = [];
  const expired = await d.uploadEvidence("tok", VRQ, "ownership_proof", file, async (url, init) => {
    putCalls.push(url);
    return { ok: true, status: 200, json: async () => ({ ...issueBody, expiresAt: "2020-01-01T00:00:00Z" }) };
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.kind, "expired");
  assert.deepEqual(putCalls, ["/api/val"]);
  // finalize 410 UPLOAD_EXPIRED maps to expired
  let n = 0;
  const fin = await d.uploadEvidence("tok", VRQ, "ownership_proof", file, async (url) => {
    n += 1;
    if (url === "/api/val" && n === 1) return { ok: true, status: 200, json: async () => issueBody };
    if (url !== "/api/val") return { ok: true, status: 200 };
    return { ok: false, status: 410, json: async () => ({ code: "UPLOAD_EXPIRED", error: "UPLOAD_EXPIRED" }) };
  });
  assert.equal(fin.ok, false);
  assert.equal(fin.kind, "expired");
});

// ── watermark ─────────────────────────────────────────────────────────
test("watermark text: acct_ id, Chicago-time stamp (CST/CDT) and the notice; no email or address", async () => {
  const w = await load("valWatermark.mjs");
  const wm = { accountRef: ACCT, issuedAtUtc: "2026-12-05T04:47:00Z", notice: "Confidential. For the verified user only. No redistribution." };
  const t = w.watermarkText(wm);
  assert.ok(t.includes(ACCT));
  assert.match(t, /Dec 4, 2026, 10:47 PM CST/);
  assert.ok(t.includes("Confidential. For the verified user only. No redistribution."));
  assert.match(w.formatChicago("2026-07-04T17:00:00Z"), /12:00 PM CDT/);
  assert.equal(w.watermarkLines(wm).length, 2);
  assert.deepEqual(w.watermarkLines({ accountRef: ACCT }, new Date("2026-12-05T04:47:00Z"))[1], "Confidential. For the verified user only. No redistribution.");
  assert.doesNotMatch(t, /@/);
  assert.equal(w.escapeXml('<a href="x">&'), "&lt;a href=&quot;x&quot;&gt;&amp;");
});

// ── consent ───────────────────────────────────────────────────────────
test("sharing consent: exact approved text, v1, unchecked payload shape", async () => {
  const c = await load("sharingConsent.mjs");
  assert.equal(c.CONSENT_LABEL, "Share this report's findings with future verified owners and buyers of this property (optional)");
  assert.equal(c.CONSENT_HELPER, "If you check this, people we verify as later owners or buyers of this property can see the inspection findings and defect photos. We remove your name, contact details and other personal information first, and the report is never shown publicly. You can withdraw this anytime for future viewers by emailing inspectortrustfeedback@gmail.com.");
  const now = new Date("2026-12-05T04:47:00Z");
  assert.deepEqual(c.buildSharingConsent(false, now), { shareWithVerified: false, consentVersion: "v1", consentedAt: "2026-12-05T04:47:00.000Z" });
  assert.equal(c.buildSharingConsent(true, now).shareWithVerified, true);
  assert.equal(c.buildSharingConsent(undefined, now).shareWithVerified, false);
  assert.equal(c.buildSharingConsent("yes", now).shareWithVerified, false);
});

// ── source lint ───────────────────────────────────────────────────────
const VAL_FILES = ["valData.mjs", "valCopy.mjs", "valWatermark.mjs", "valViews.jsx", "sharingConsent.mjs", "SharingConsentField.jsx"];

test("lint: VAL files never touch browser storage, console, analytics, the URL or the page title", () => {
  const banned = [/localStorage/, /sessionStorage/, /indexedDB/, /\bconsole\b/, /\bgtag\b/, /\banalytics\b/i, /\bposthog\b/i, /document\.title/, /history\.(push|replace)State/, /location\.(hash|search|href|assign|replace)/, /navigator\.sendBeacon/, /serviceWorker/, /document\.cookie/, /maps\.googleapis|places\.|autocomplete=["']street/i];
  for (const f of VAL_FILES) {
    const src = read(f).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const re of banned) assert.doesNotMatch(src, re, `${f} matches ${re}`);
  }
});

test("lint: no scores, grades, risk or fraud wording and no original-file UI in the VAL files", () => {
  for (const f of VAL_FILES) {
    const src = read(f).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(src, /\b(score|grade|fraud|risk|ranking|rankings)\b/i, f);
    assert.doesNotMatch(src, /download original|original pdf|downloadOriginal|original_url/i, f);
  }
});

test("copy lint: marketing says 'for verified owners and buyers', never open search, hit counts or autocomplete", async () => {
  const { VAL_COPY } = await load("valCopy.mjs");
  const all = JSON.stringify(VAL_COPY);
  for (const re of [/search any/i, /look ?up any/i, /find any address/i, /\bsearch\b/i, /autocomplete/i, /suggest/i, /\bany (home|house|property|address)\b/i]) assert.doesNotMatch(all, re, String(re));
  assert.match(VAL_COPY.intro, /for verified owners and buyers/i);
  assert.match(VAL_COPY.explainer, /^For verified owners and buyers\./);
  assert.equal(VAL_COPY.emptyView, "No shareable reports are available for this address.");
  assert.equal(VAL_COPY.deniedGeneric, "We couldn't verify this request.");
  assert.equal(VAL_COPY.received, "Request received. We usually review requests within two business days.");
  assert.match(VAL_COPY.attestation, /^I confirm that I am the person named in this request/);
  assert.equal(VAL_COPY.deniedAgain, "You can start a new request with additional evidence, or email inspectortrustfeedback@gmail.com if you think this is a mistake.");
  assert.doesNotMatch(read("valCopy.mjs"), /LEGAL-REVIEW/);
  assert.equal(VAL_COPY.capOf(2, 3), "2 of 3 verified properties");
  assert.equal(VAL_COPY.emailUnconfirmed, "Confirm your email to continue");
  assert.equal(VAL_COPY.rateLimited, "Please try again later.");
  assert.ok(VAL_COPY.capReachedError);
  assert.ok(VAL_COPY.uploadExpired);
  assert.ok(VAL_COPY.evidenceRejected);
  assert.equal(VAL_COPY.withholdAction, "Withhold reports for this address");
  assert.match(read("valCopy.mjs"), /\/\/ owner withhold/);
});

test("withhold list: only whd_ ids and known statuses; no address", async () => {
  const d = await load("valData.mjs");
  const WHD = "whd_" + "H".repeat(22);
  const list = d.normalizeWithholds({
    withholds: [
      { withholdId: WHD, status: "pending_review", requestedAt: "2026-12-04T00:00:00Z", appliedAt: null, addressDisplay: FAKE_ADDR },
      { withholdId: "nope", status: "active" },
      { withholdId: WHD, status: "weird" },
    ],
  });
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]).sort(), ["appliedAt", "requestedAt", "status", "withholdId"]);
  assert.equal(JSON.stringify(list).includes(FAKE_ADDR), false);
  assert.ok(d.isWhdId(WHD));
  assert.equal(d.isWhdId(GRT), false);
});

// ── render tests (esbuild bundle of valViews.jsx, server-side render) ──
function compileViews(flags = {}) {
  const esbuild = require("esbuild");
  const define = {};
  for (const k of ["VITE_VAL_ENABLED", "VITE_UPLOAD_SHARING_CONSENT_ENABLED", "VITE_VAL_PDF_ENABLED", "VITE_PRIVACY_PAGES_ENABLED"]) define[`import.meta.env.${k}`] = JSON.stringify(flags[k] || "false");
  define["import.meta.env.VITE_PRIVACY_PAGES_ENABLED"] = JSON.stringify(flags.VITE_PRIVACY_PAGES_ENABLED || "true");
  const out = esbuild.buildSync({
    entryPoints: [path.join(SRC, "valViews.jsx")], bundle: true, write: false, format: "cjs", platform: "node",
    jsx: "automatic", loader: { ".jsx": "jsx" }, external: ["react", "react-dom", "react/jsx-runtime"], define, logLevel: "silent",
  });
  const mod = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}
const render = (el) => require("react-dom/server").renderToStaticMarkup(el);
const h = (...a) => require("react").createElement(...a);

test("render: property view shows address heading, findings, year, watermark with acct_ + Chicago time; nothing else", async () => {
  const v = compileViews();
  const d = await load("valData.mjs");
  const view = d.normalizeValView(goodView());
  const html = render(h(v.ValPropertyView, { view, grantId: GRT, token: "tok", onBack() {}, onCloseGrant() {}, now: new Date("2026-12-05T04:47:00Z") }));
  assert.ok(html.includes(FAKE_ADDR));
  assert.ok(html.includes("Inspected in 2024"));
  assert.ok(html.includes("Flashing is loose near the chimney."));
  assert.ok(html.includes('data-val-watermark="true"'));
  assert.ok(html.includes("patternTransform=\"rotate(-28)\""));
  assert.ok(html.includes(ACCT));
  assert.match(html, /Dec 4, 2026, 10:47 PM CST/);
  assert.ok(html.includes("Confidential. For the verified user only. No redistribution."));
  assert.ok(html.includes("@media print") && html.includes(".val-wm"), "watermark prints");
  assert.ok(html.includes("Close this verification"));
  assert.doesNotMatch(html, /download/i, "no original download, and the PDF button is off");
  assert.doesNotMatch(html, /score|grade|fraud|risk|rank/i);
  assert.doesNotMatch(html, /href="[^"]*(123|Example)/, "no address in any link");
  assert.match(html, /mailto:inspectortrustfeedback@gmail\.com\?subject=Report%20a%20problem%20with%20a%20report&amp;body=Report%20ID%3A%20rpt_/);
  assert.doesNotMatch(html, /mailto:[^"]*Example/);
});

test("render: empty view shows exactly the neutral sentence", async () => {
  const v = compileViews();
  const d = await load("valData.mjs");
  const html = render(h(v.ValPropertyView, { view: d.normalizeValView(goodView({ reports: [] })), grantId: GRT, token: "tok", onBack() {}, onCloseGrant() {} }));
  assert.ok(html.includes("No shareable reports are available for this address."));
  assert.doesNotMatch(html, /consent|exist/i);
});

test("render: PDF button exists only when VAL_PDF_ENABLED is on", async () => {
  const d = await load("valData.mjs");
  const view = d.normalizeValView(goodView());
  const props = { view, grantId: GRT, token: "tok", onBack() {}, onCloseGrant() {} };
  assert.doesNotMatch(render(h(compileViews().ValPropertyView, props)), /Download watermarked PDF/);
  assert.match(render(h(compileViews({ VITE_VAL_PDF_ENABLED: "true" }).ValPropertyView, props)), /Download watermarked PDF/);
});

test("render: home lists only this account's grants; cap indicator; button disabled at the cap; no hit counts", async () => {
  const v = compileViews();
  const d = await load("valData.mjs");
  const grants = d.normalizeGrants({ max: 3, used: 2, grants: [{ grantId: GRT, role: "owner", addressDisplay: FAKE_ADDR, status: "active" }] });
  const requests = d.normalizeRequests([{ requestId: VRQ, role: "buyer", status: "received", updatedAt: "2026-12-04" }, { requestId: "vrq_" + "G".repeat(22), role: "owner", status: "denied", updatedAt: "2026-12-04" }]);
  const WHD = "whd_" + "H".repeat(22);
  const withholds = d.normalizeWithholds({ withholds: [{ withholdId: WHD, status: "pending_review", requestedAt: "2026-12-04" }] });
  let html = render(h(v.ValHome, { grants, requests, withholds, onOpen() {}, onRequest() {}, onAddEvidence() {}, onWithhold() {} }));
  assert.ok(html.includes("2 of 3 verified properties"));
  assert.ok(html.includes("For verified owners and buyers."));
  assert.ok(html.includes(FAKE_ADDR));
  assert.ok(html.includes("We couldn&#x27;t verify this request.") || html.includes("We couldn't verify this request."));
  assert.ok(html.includes("Withhold reports for this address"));
  assert.ok(html.includes("Under review"));
  assert.doesNotMatch(html, /vrq_|grt_|whd_/, "opaque ids are not printed");
  assert.doesNotMatch(html, /<button[^>]*disabled[^>]*>Request access/);
  const capped = d.normalizeGrants({ max: 3, used: 3, grants: [] });
  html = render(h(v.ValHome, { grants: capped, requests: [], withholds: [], onOpen() {}, onRequest() {}, onAddEvidence() {} }));
  assert.match(html, /<button[^>]*disabled=""[^>]*>Request access to a property<\/button>/);
  assert.ok(html.includes("Contact us to request a higher limit."));
  assert.doesNotMatch(html, /\b\d+ (reports?|results?|matches)\b/i);
  const buyerOnly = d.normalizeGrants({ max: 3, used: 1, grants: [{ grantId: GRT, role: "buyer", addressDisplay: FAKE_ADDR, status: "active" }] });
  html = render(h(v.ValHome, { grants: buyerOnly, requests: [], onOpen() {}, onRequest() {}, onAddEvidence() {}, onWithhold() {} }));
  assert.doesNotMatch(html, /Withhold reports for this address/, "withhold is owner-only");
});

test("render: property view withhold is owner-only; server watermark notice is used", async () => {
  const v = compileViews();
  const d = await load("valData.mjs");
  const view = d.normalizeValView(goodView({ watermark: { accountRef: ACCT, issuedAt: "2026-12-04T22:47:00-06:00", issuedAtUtc: "2026-12-05T04:47:00Z", notice: "Custom server notice." } }));
  const owner = render(h(v.ValPropertyView, { view, grantId: GRT, role: "owner", token: "tok", onBack() {}, onCloseGrant() {}, onWithhold() {}, now: new Date("2026-12-05T04:47:00Z") }));
  assert.ok(owner.includes("Withhold reports for this address"));
  assert.ok(owner.includes("Custom server notice."));
  const buyer = render(h(v.ValPropertyView, { view, grantId: GRT, role: "buyer", token: "tok", onBack() {}, onCloseGrant() {}, onWithhold() {} }));
  assert.doesNotMatch(buyer, /Withhold reports for this address/);
});

test("render: wizard step 1 offers owner, buyer, realtor and routes uploaders to My Reports; no address box on the home screen", async () => {
  const v = compileViews();
  const html = render(h(v.ValRequestWizard, { token: "tok", onDone() {}, onCancel() {}, onGoMyReports() {}, onError() {} }));
  assert.ok(html.includes("Current owner") && html.includes("Buyer under contract") && html.includes("Licensed Texas realtor"));
  assert.ok(html.includes("I uploaded the report"));
  assert.doesNotMatch(html, /<input[^>]*type="text"/);
  const d = await load("valData.mjs");
  const home = render(h(v.ValHome, { grants: d.normalizeGrants({}), requests: [], onOpen() {}, onRequest() {}, onAddEvidence() {} }));
  assert.doesNotMatch(home, /<input/, "the home screen has no input at all, so no address search");
});

test("render: SharingConsentField is unchecked, not required, exact label and helper", async () => {
  const esbuild = require("esbuild");
  const out = esbuild.buildSync({ entryPoints: [path.join(SRC, "SharingConsentField.jsx")], bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", loader: { ".jsx": "jsx" }, external: ["react", "react-dom", "react/jsx-runtime"], logLevel: "silent" });
  const mod = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(mod, mod.exports, require);
  const html = render(h(mod.exports.default, { checked: false, onChange() {} }));
  assert.doesNotMatch(html, /checked=""/);
  assert.doesNotMatch(html, /required/);
  assert.ok(html.includes("Share this report&#x27;s findings with future verified owners and buyers of this property (optional)"));
  assert.ok(html.includes("inspectortrustfeedback@gmail.com"));
  assert.match(html, /<input[^>]*type="checkbox"/);
});

// ── builds (the important one) ────────────────────────────────────────
function build(env) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "val-build-"));
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (k.startsWith("VITE_")) delete clean[k];
  execFileSync(path.join(ROOT, "node_modules/.bin/vite"), ["build", "--outDir", out, "--emptyOutDir"], { cwd: ROOT, env: { ...clean, ...env }, stdio: "pipe" });
  const files = fs.readdirSync(path.join(out, "assets"));
  const js = files.filter((f) => /\.m?js$/.test(f));
  const all = js.map((f) => fs.readFileSync(path.join(out, "assets", f), "utf8")).join("\n");
  fs.rmSync(out, { recursive: true, force: true });
  return { files, all };
}

const VAL_STRINGS = ["Verified properties", "verified owners and buyers", "No shareable reports", "val_view", "grants_list", "request_list", "request_create", "evidence_upload_url", "evidence_finalize", "grant_close", "val_photo", "val_pdf", "realtor_confirm_lookup", "realtor_confirm_accept", "val_confirm", "withhold_request", "withhold_list", "grt_", "vrq_", "acct_", "evd_", "whd_", "VAL_UNAVAILABLE", "data-val-", "Treated defect photos", "verify this request", "Close this verification", "Withhold reports for this address", "my connection to this property", "Request access to a property", "Confirm your email to continue"];
const CONSENT_STRINGS = ["Share this report", "shareWithVerified", "consentVersion", "sharingConsent", "withdraw this anytime"];

test("BUILD flags off: dist has no VAL chunk, no VAL strings and no consent text", () => {
  const { files, all } = build({});
  assert.deepEqual(files.filter((f) => /val/i.test(f)), [], "no val chunk file");
  for (const s of VAL_STRINGS) assert.ok(!all.includes(s), `flags-off dist contains ${JSON.stringify(s)}`);
  for (const s of CONSENT_STRINGS) assert.ok(!all.includes(s), `flags-off dist contains ${JSON.stringify(s)}`);
});

test("BUILD flags on: VAL chunk is lazy, screens compile, consent ships in the main chunk, PDF only with its own flag", () => {
  const on = build({ VITE_VAL_ENABLED: "true", VITE_UPLOAD_SHARING_CONSENT_ENABLED: "true" });
  const chunk = on.files.find((f) => /^valViews-.*\.js$/.test(f));
  assert.ok(chunk, "valViews chunk exists");
  const main = on.files.find((f) => /^index-.*\.js$/.test(f));
  assert.ok(main);
  assert.ok(on.all.includes("No shareable reports are available for this address."));
  assert.ok(on.all.includes("Share this report"));
  assert.ok(on.all.includes("evidence_upload_url"));
  assert.ok(on.all.includes("realtor_confirm_lookup"));
  assert.ok(on.all.includes("realtor_confirm_accept"));
  assert.ok(on.all.includes("withhold_request"));
  assert.ok(on.all.includes("Confirm your email to continue"));
  assert.ok(!on.all.includes("realtor_confirm_info"));
  assert.ok(!on.all.includes("Download watermarked PDF"));
  assert.ok(!on.all.includes("val_pdf"), "PDF code is gone when only VAL is on");
  const pdf = build({ VITE_VAL_ENABLED: "true", VITE_VAL_PDF_ENABLED: "true" });
  assert.ok(pdf.all.includes("Download watermarked PDF"));
  assert.ok(pdf.all.includes("val_pdf"));
});

test("BUILD: VAL on and consent off keeps the consent text out", () => {
  const { all } = build({ VITE_VAL_ENABLED: "true" });
  for (const s of CONSENT_STRINGS) assert.ok(!all.includes(s), s);
});
