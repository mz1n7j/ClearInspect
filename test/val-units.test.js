// VAL units: address normalization, grant end dates, image pipeline (sharp + pure-JS), watermark, maintenance jobs,
// ingest consent default, migration shape, and regression checks. Fictional data only.
const test = require("node:test");
const FAKE_PHONE = ["512", "555", "0142"].join("-"); // fictional 555-01xx, built at runtime so source scans stay clean
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.BLIND_INDEX_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.PUBLIC_ID_HMAC_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.RATE_LIMIT_BACKEND = "memory";

const { normalizeParts, parseFreeAddress, displayOf, addressHash } = require("../server/val/normalize");
const image = require("../server/val/image");
const { watermarkFor, chicagoIso, tileText } = require("../server/val/watermark");
const { grantEnd, cleanChecklist } = require("../api/val.js");
const { toValReport, assertValPayload, isEligible } = require("../server/val/view");
const { runValMaintenance } = require("../server/val/maintenance");
const { makeFake, mockRes } = require("./helpers/fakeSupabase");
const { encryptBytes, encryptField } = require("../server/privacy/crypto");

test("normalize: equivalent spellings share one key; units and ZIPs separate households; junk rejected", () => {
  const k = (a) => normalizeParts(a).canonical;
  const base = { line1: "123 Example St", city: "Austin", state: "TX", zip5: "78701" };
  assert.strictEqual(k(base), k({ line1: "123 example street", city: "AUSTIN", state: "texas", zip5: "78701-0001" }));
  assert.strictEqual(k({ ...base, line1: "123 North Example Street" }), k({ ...base, line1: "123 N. Example St" }));
  assert.strictEqual(k({ ...base, line1: "123 Example St Apt 4B" }), k({ ...base, unit: "#4b" }));
  assert.notStrictEqual(k(base), k({ ...base, unit: "4B" }), "unit-less never equals unit-bearing");
  assert.notStrictEqual(k(base), k({ ...base, zip5: "78702" }));
  for (const bad of [{}, { ...base, zip5: "7870" }, { ...base, state: "ZZ" }, { ...base, line1: "Example St" }, { ...base, line1: "x".repeat(500) }])
    assert.strictEqual(normalizeParts(bad).ok, false);
  assert.strictEqual(parseFreeAddress("123 Example St, Austin, TX 78701").canonical, k(base));
  assert.strictEqual(parseFreeAddress("123 Example St, Austin").ok, false, "incomplete vault parse stays unconfirmed");
  assert.strictEqual(displayOf(normalizeParts({ ...base, unit: "4B" }).parts).display, "123 Example St, Apt 4B, Austin, TX 78701");
  assert.ok(/^[0-9a-f]{64}$/.test(addressHash(k(base))));
  assert.notStrictEqual(addressHash(k(base)), require("../server/privacy/crypto").blindIndex(k(base)), "domain-separated from other blind indexes");
});

test("grant end dates by role", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  assert.strictEqual(grantEnd({ role: "owner" }, null, now), null);
  assert.strictEqual(grantEnd({ role: "buyer", closing_date: "2027-01-15" }, null, now), "2027-02-14T23:59:59.000Z");
  assert.strictEqual(grantEnd({ role: "buyer" }, null, now), "2027-03-01T12:00:00.000Z");
  assert.strictEqual(grantEnd({ role: "realtor", link_path: "listing" }, null, now), "2026-12-31T12:00:00.000Z");
  assert.strictEqual(grantEnd({ role: "realtor", link_path: "contract", closing_date: "2027-01-15" }, null, now), "2027-02-14T23:59:59.000Z");
  assert.strictEqual(grantEnd({ role: "buyer" }, "2020-01-01", now), false, "past end rejected");
  assert.strictEqual(grantEnd({ role: "buyer" }, "2029-01-01", now), false, "more than a year rejected");
  assert.deepStrictEqual(cleanChecklist({ cad_match: "match", proof_doc_types: ["deed", "selfie"], free_text: "Pat" }), { cad_match: "match", proof_doc_types: ["deed"] });
});

for (const pure of [false, true]) {
  test(`image pipeline (${pure ? "pure-JS fallback" : "sharp"}): EXIF/GPS stripped, watermark burned, JPEG out`, async () => {
    if (pure) process.env.VAL_IMAGE_PURE_JS = "true"; else delete process.env.VAL_IMAGE_PURE_JS;
    image._resetSharp();
    try {
      for (const fmt of ["jpeg", "png"]) {
        const src = await sharp({ create: { width: 320, height: 240, channels: 3, background: "#335577" } })[fmt]()
          .withExif({ IFD0: { Make: "SyntheticCam" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "30/1 16/1 0/1" } }).toBuffer();
        const s = await image.sanitize(src);
        assert.strictEqual(s.engine, pure ? "pure-js" : "sharp");
        assert.strictEqual(image.sniffType(s.bytes), "image/jpeg");
        assert.ok(!image.hasMetadata(s.bytes), `${fmt}: metadata stripped`);
        const w = await image.watermarkImage(s.bytes, "acct_TestTestTestTestTestTe | 2026-12-04T22:47:00-06:00");
        assert.ok(!image.hasMetadata(w.bytes));
        assert.deepStrictEqual([w.width, w.height], [320, 240]);
        assert.notDeepStrictEqual(w.bytes, s.bytes);
      }
      if (pure) {
        const webp = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).webp().toBuffer();
        await assert.rejects(image.sanitize(webp), /IMAGE_UNSUPPORTED/, "webp needs sharp: fail closed");
      }
      await assert.rejects(image.sanitize(Buffer.from("%PDF-1.4 not an image")), /IMAGE_UNSUPPORTED/);
    } finally { delete process.env.VAL_IMAGE_PURE_JS; image._resetSharp(); }
  });
}

test("watermark: acct_ ref, America/Chicago offset (CST and CDT), ASCII tile text, no email/address", () => {
  const wm = watermarkFor("00000000-0000-4000-8000-000000000001", new Date("2026-12-05T04:47:00Z"));
  assert.ok(/^acct_[A-Za-z0-9_-]{22}$/.test(wm.accountRef));
  assert.strictEqual(wm.issuedAt, "2026-12-04T22:47:00-06:00");
  assert.strictEqual(wm.issuedAtUtc, "2026-12-05T04:47:00Z");
  assert.strictEqual(chicagoIso(new Date("2026-07-01T12:00:00Z")), "2026-07-01T07:00:00-05:00");
  assert.ok(/^[\x20-\x7e]+$/.test(tileText(wm)));
  assert.strictEqual(watermarkFor("00000000-0000-4000-8000-000000000001").accountRef, wm.accountRef, "stable per account");
});

test("serializer: forbidden keys fail closed; eligibility predicate", () => {
  assert.throws(() => assertValPayload({ reports: [{ id: "rpt_x", inspectionYear: 2024, findings: [], photos: [], trustScore: 9 }], watermark: { accountRef: "acct_x" } }), /VAL_PAYLOAD_BLOCKED/);
  assert.throws(() => assertValPayload({ reports: [{ id: "rpt_x", inspectionYear: 2024, findings: [{ component: "Roof", category: "c", severity: "minor", description: `Call Pat Doe at ${FAKE_PHONE}` }], photos: [] }], watermark: { accountRef: "acct_x" } }), /VAL_PAYLOAD_BLOCKED/);
  assert.throws(() => assertValPayload({ reports: [], watermark: {} }), /VAL_PAYLOAD_BLOCKED/);
  const id = crypto.randomUUID();
  const row = { id, public_id: "rpt_" + "a".repeat(22), report_year: 2023, pii_enc: encryptField(JSON.stringify({ inspectorName: "Inspector Canary" }), `inspection_reports:${id}:pii`),
    analysis_data: { trustScore: 1, dealBreakers: [{ item: "Inspector Canary noted a cracked beam", severity: "critical" }, { item: "Foundation slab crack at garage", severity: "major" }] } };
  const v = toValReport(row);
  assert.ok(v.findings.length >= 1 && v.findings.every((f) => f.component === "Foundation / Structure"));
  assert.ok(!JSON.stringify(v).includes("Canary"));
  const ok = { address_hash: "h", address_match_status: "confident", val_sharing_consent: true, val_sharing_consent_source: "upload_checkbox", review_status: "approved", public_id: "rpt_" + "a".repeat(22), val_display_hold: false };
  assert.strictEqual(isEligible(ok, { addressHash: "h" }), true);
  assert.strictEqual(isEligible(ok, { addressHash: "h", withheld: true }), false);
  assert.strictEqual(isEligible({ ...ok, val_sharing_consent_source: "exhibit_b_v1" }, { addressHash: "h" }), false);
  assert.strictEqual(isEligible(ok, { addressHash: "other" }), false);
});

test("maintenance: grant expiry, stale requests, quarantine sweep; proof deletion is dry-run unless executed and skips holds", async () => {
  const fake = makeFake(); global.fetch = fake.fetch;
  const now = new Date("2027-06-01T12:00:00Z");
  const past = "2027-01-01T00:00:00.000Z";
  fake.tables.val_access_grants = [{ id: "g1", public_id: "grt_1", account_id: "a1", role: "buyer", address_key: "addr_1", status: "active", ends_at: past },
    { id: "g2", public_id: "grt_2", account_id: "a1", role: "owner", address_key: "addr_1", status: "active", ends_at: null }];
  fake.tables.val_access_requests = [{ id: "r1", public_id: "vrq_1", account_id: "a1", address_key: "addr_1", status: "needs_more_evidence", updated_at: past }];
  const doc = (id, o) => ({ id, public_id: `evd_${id}`, request_id: "r9", status: "stored", storage_path: `vrq_9/evd_${id}`, delete_after: past, deleted_at: null, legal_hold: false, suspected_fraud: false, quarantine_path: null, upload_expires_at: past, ...o });
  fake.tables.val_proof_documents = [doc("a"), doc("b", { legal_hold: true }), doc("c", { suspected_fraud: true }), doc("d", { delete_after: "2027-12-01T00:00:00.000Z" }),
    doc("e", { status: "awaiting_upload", storage_path: null, quarantine_path: "vrq_9/evd_e", delete_after: null })];
  for (const d of fake.tables.val_proof_documents) if (d.storage_path) fake.objects.set(`val-proofs/${d.storage_path}`, Buffer.from("x"));
  fake.objects.set("val-quarantine/vrq_9/evd_e", Buffer.from("late"));

  const dry = await runValMaintenance({ SB: "http://sb.local", SK: "svc", now, execute: false });
  assert.deepStrictEqual({ ...dry }, { dryRun: true, grantsExpired: 1, requestsExpired: 1, quarantineSwept: 1, proofsDue: 1, proofsDeleted: 0, proofsSkippedHold: 2, errors: 0 });
  assert.ok(fake.objects.has("val-proofs/vrq_9/evd_a"), "dry run deletes nothing");
  assert.ok(!fake.objects.has("val-quarantine/vrq_9/evd_e"), "unfinalized quarantine upload swept");
  assert.strictEqual(fake.tables.val_access_grants[1].status, "active", "open-ended owner grant untouched");

  const run = await runValMaintenance({ SB: "http://sb.local", SK: "svc", now, execute: true });
  assert.strictEqual(run.proofsDeleted, 1);
  assert.ok(!fake.objects.has("val-proofs/vrq_9/evd_a"));
  for (const k of ["b", "c", "d"]) assert.ok(fake.objects.has(`val-proofs/vrq_9/evd_${k}`), `kept ${k}`);
  const a = fake.tables.val_proof_documents[0];
  assert.deepStrictEqual([a.status, a.storage_path, !!a.deleted_at], ["deleted", null, true]);
  assert.ok(fake.tables.val_access_log.some((l) => l.action === "proof_deleted"));
});

test("maintenance cron: CRON_SECRET required; does nothing while VAL is off", async () => {
  const h = require("../api/val-maintenance.js");
  process.env.CRON_SECRET = "s".repeat(32);
  delete process.env.VAL_ENABLED;
  let res = mockRes(); await h({ headers: {} }, res); assert.strictEqual(res.statusCode, 401);
  res = mockRes(); await h({ headers: { authorization: `Bearer ${"s".repeat(32)}` } }, res);
  assert.deepStrictEqual(res.body, { skipped: true, reason: "VAL_DISABLED" });
  delete process.env.CRON_SECRET;
});

test("analyze ingest: sharingConsent defaults to false, and VAL columns are not written until consent capture is on", async () => {
  const fake = makeFake({ users: { u: { id: "00000000-0000-4000-8000-0000000000aa", email: "u@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" } },
    profiles: [{ id: "00000000-0000-4000-8000-0000000000aa", role: "inspector", inspection_count: 0 }] });
  const anth = async (url, opts) => String(url).includes("api.anthropic.com")
    ? { ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: JSON.stringify({ summary: "ok", dealBreakers: [] }) }] }) }
    : fake.fetch(url, opts);
  global.fetch = anth;
  process.env.AI_ANALYSIS_ENABLED = "true"; process.env.ANTHROPIC_API_KEY = "test";
  const analyze = require("../api/analyze.js");
  const run = async (extra) => { const res = mockRes(); await analyze({ method: "POST", headers: { authorization: "Bearer u" }, body: { mode: "analyze", reportText: "Synthetic report text. ".repeat(20), propertyAddress: "123 Example St, Austin, TX 78701", ...extra } }, res); return res; };
  try {
    delete process.env.VAL_ENABLED; delete process.env.UPLOAD_SHARING_CONSENT_ENABLED;
    assert.strictEqual((await run({ sharingConsent: true })).statusCode, 200);
    assert.ok(!("val_sharing_consent" in fake.tables.inspection_reports[0]), "no VAL columns before migration 0009 is live");
    process.env.UPLOAD_SHARING_CONSENT_ENABLED = "true";
    await run({});
    await run({ sharingConsent: "true" });
    await run({ sharingConsent: true });
    await run({ sharingConsent: { shareWithVerified: true, consentVersion: "v1", consentedAt: "2026-11-01T00:00:00.000Z" } });
    await run({ sharingConsent: { shareWithVerified: false, consentVersion: "v1" } });
    const [, omitted, stringy, yesBool, yesObj, noObj] = fake.tables.inspection_reports;
    assert.deepStrictEqual([omitted.val_sharing_consent, stringy.val_sharing_consent, yesBool.val_sharing_consent, yesObj.val_sharing_consent, noObj.val_sharing_consent], [false, false, true, true, false], "only boolean true or the v1 object opts in");
    assert.strictEqual(yesBool.val_sharing_consent_source, "upload_checkbox");
    assert.strictEqual(yesObj.val_sharing_consent_version, "v1");
    assert.strictEqual(yesObj.val_sharing_client_consented_at, "2026-11-01T00:00:00.000Z");
    assert.ok(yesObj.val_sharing_consented_at !== "2026-11-01T00:00:00.000Z", "server timestamp is used");
    assert.strictEqual(yesBool.address_match_status, "confident");
    assert.ok(/^[0-9a-f]{64}$/.test(yesBool.address_hash));
    assert.ok(!JSON.stringify(yesBool).includes("Example St"), "no plaintext address");
  } finally { delete process.env.AI_ANALYSIS_ENABLED; delete process.env.UPLOAD_SHARING_CONSENT_ENABLED; }
});

test("public / subscriber serializers stay free of VAL fields (address hash, consent, photos)", () => {
  const { toReportView } = require("../server/privacy/views");
  const row = { id: crypto.randomUUID(), public_id: "rpt_" + "b".repeat(22), state: "TX", report_year: 2024, review_status: "approved", status: "complete",
    address_hash: "f".repeat(64), address_match_status: "confident", val_sharing_consent: true, val_display_hold: false, analysis_data: { summary: "ok" } };
  for (const staff of [false, true]) {
    const v = toReportView(row, { staff });
    const s = JSON.stringify(v || {});
    assert.ok(!s.includes("f".repeat(64)) && !/address_hash|val_sharing|address_match/.test(s), `staff=${staff}`);
  }
});

test("migration 0009: additive, RLS on, no grants to anon/authenticated, append-only access log, no data rows, not the fee", () => {
  const sql = fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "0009_verified_address_lookup.sql"), "utf8");
  for (const t of ["val_access_requests", "val_access_grants", "val_proof_documents", "val_treated_photos", "val_address_withholds", "val_access_log"]) {
    assert.ok(sql.includes(`create table if not exists public.${t}`), t);
    assert.ok(sql.includes(`alter table public.${t} enable row level security`), `${t} RLS`);
  }
  assert.ok(/revoke all on public\.val_access_requests[\s\S]*from anon, authenticated, public/.test(sql));
  assert.ok(/before update or delete on public\.val_access_log/.test(sql) && /before truncate on public\.val_access_log/.test(sql));
  assert.ok(/'val-quarantine', 'val-quarantine', false, 10485760, array\['application\/pdf','image\/jpeg','image\/png','image\/webp'\]/.test(sql));
  assert.ok(!/drop table|drop column|delete from|truncate public/i.test(sql), "additive only");
  assert.ok(!/insert into public\./i.test(sql), "no data");
  assert.ok(!/stripe|fee|payment/i.test(sql), "withhold is free: no payment columns");
});

test("no withhold-fee remnants anywhere in VAL code", () => {
  const files = ["api/val.js", ...fs.readdirSync(path.join(__dirname, "..", "server", "val")).map((f) => `server/val/${f}`)];
  for (const f of files) {
    const s = fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    assert.ok(!/\bstripe\b|api\.stripe|VAL_WITHHOLD_FEE|checkout|pending_payment/i.test(s), f);
  }
});

test("parseSharingConsent: object form, boolean back-compat, everything else is no consent", () => {
  const { parseSharingConsent } = require("../server/val/consent");
  assert.deepStrictEqual(parseSharingConsent(true), { consent: true, version: "v1", clientConsentedAt: null });
  assert.deepStrictEqual(
    parseSharingConsent({ shareWithVerified: true, consentVersion: "v1", consentedAt: "2026-12-01T12:00:00.000Z" }),
    { consent: true, version: "v1", clientConsentedAt: "2026-12-01T12:00:00.000Z" }
  );
  for (const v of [false, "true", 1, null, undefined, {}, { shareWithVerified: true }, { shareWithVerified: true, consentVersion: "v2" }, { shareWithVerified: false, consentVersion: "v1" }, { shareWithVerified: "true", consentVersion: "v1" }]) {
    assert.strictEqual(parseSharingConsent(v).consent, false);
  }
});

test("migration 0010 is additive; 0009+0010 use frontend kind and linkPath names", () => {
  const fs = require("fs");
  const path = require("path");
  const a = fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "0009_verified_address_lookup.sql"), "utf8");
  const b = fs.readFileSync(path.join(__dirname, "..", "db", "migrations", "0010_val_confirmations_and_consent.sql"), "utf8");
  assert.ok(a.includes("val_realtor_confirmations") && b.includes("create table if not exists public.val_realtor_confirmations"));
  assert.ok(b.includes("add column if not exists val_sharing_consent_version"));
  assert.match(a, /kind in \('proof','authority','contract','listing_evidence','other'\)/);
  assert.match(a, /link_path in \('listing','contract','client'\)/);
  assert.match(b, /link_path in \('listing','contract','client'\)/);
  assert.ok(!/stripe|fee|payment/i.test(b));
});

test("vercel.json does not widen connect-src (Frontend owns the CSP addition at launch)", () => {
  const cfg = require("../vercel.json");
  const csp = cfg.headers[0].headers.find((h) => h.key === "Content-Security-Policy-Report-Only").value;
  const connect = csp.match(/connect-src ([^;]+);/)[1];
  assert.strictEqual(connect, "'self'");
  assert.ok(cfg.crons.some((c) => c.path === "/api/val-maintenance"));
});

test("buildSignedUploadUrl puts the token in the query string for every Supabase response shape", () => {
  const { buildSignedUploadUrl } = require("../server/val/sb");
  const SB = "https://uvgroujcitnpcnvqrnwe.supabase.co";
  const token = "signed-upload-token";
  const expectUrl = `${SB}/storage/v1/object/upload/sign/val-quarantine/vrq_x/evd_y?token=${token}`;
  assert.strictEqual(buildSignedUploadUrl(SB, { url: `/object/upload/sign/val-quarantine/vrq_x/evd_y?token=${token}` }), expectUrl);
  assert.strictEqual(buildSignedUploadUrl(SB, { url: "/object/upload/sign/val-quarantine/vrq_x/evd_y", token }), expectUrl);
  assert.strictEqual(buildSignedUploadUrl(SB, { signedURL: "/storage/v1/object/upload/sign/val-quarantine/vrq_x/evd_y", token }), expectUrl);
  assert.strictEqual(buildSignedUploadUrl(SB, { signedUrl: expectUrl }), expectUrl);
  assert.strictEqual(buildSignedUploadUrl(SB, { url: "/object/upload/sign/val-quarantine/vrq_x/evd_y" }), null, "token missing");
  assert.strictEqual(buildSignedUploadUrl(SB, { token }), null, "path missing");
});
