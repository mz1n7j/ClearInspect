// P2 metadata strip + P10 photo path allowlist. Synthetic fixtures only.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { stripImageMetadata, stripPng, stripWebp, hasMetadataMarkers } = require("../server/privacy/stripImageMeta");
const { isAllowedPhotoPath, normalizeStoragePath, parseUtc } = require("../server/privacy/photoPath");

test("normalizeStoragePath: leading slash, bucket prefix, and URL encoding all collapse to the object key", () => {
  const b = "inspection-photos";
  const want = "user-1/old-a.jpg";
  for (const p of ["user-1/old-a.jpg", "/user-1/old-a.jpg", "inspection-photos/user-1/old-a.jpg", "/inspection-photos/user-1/old-a.jpg", "user-1%2Fold-a.jpg", "inspection-photos%2Fuser-1%2Fold-a.jpg"]) {
    assert.strictEqual(normalizeStoragePath(p, b), want, p);
  }
  assert.strictEqual(normalizeStoragePath("user-1/../other.jpg", b), "");
});

test("parseUtc treats zone-less instants as UTC", () => {
  assert.strictEqual(parseUtc("2020-06-01T12:00:00"), Date.parse("2020-06-01T12:00:00.000Z"));
  assert.strictEqual(parseUtc("2020-06-01T12:00:00.500"), Date.parse("2020-06-01T12:00:00.500Z"));
  assert.strictEqual(parseUtc("2020-06-01"), Date.parse("2020-06-01T00:00:00.000Z"));
  assert.strictEqual(parseUtc("2020-06-01T12:00:00Z"), Date.parse("2020-06-01T12:00:00.000Z"));
});

test("isAllowedPhotoPath only accepts the caller's prefix or the report's own ids", () => {
  const ctx = { userId: "u-owner", reportId: "11111111-0000-4000-8000-000000000001", publicId: "rpt_aaaaaaaaaaaaaaaaaaaaaa" };
  assert.ok(isAllowedPhotoPath("u-owner/a.jpg", ctx));
  assert.ok(isAllowedPhotoPath("/inspection-photos/u-owner/a.jpg", { ...ctx, bucket: "inspection-photos" }));
  assert.ok(isAllowedPhotoPath(`${ctx.reportId}/a.jpg`, ctx));
  assert.ok(isAllowedPhotoPath(`${ctx.publicId}/a.jpg`, ctx));
  assert.ok(!isAllowedPhotoPath("other-user/a.jpg", ctx));
  assert.ok(!isAllowedPhotoPath("../u-owner/a.jpg", ctx));
  assert.ok(!isAllowedPhotoPath("u-owner", ctx));
});

function pngWithText() {
  const crc32 = (buf) => {
    let c = ~0; for (const x of buf) { c ^= x; for (let i = 0; i < 8; i++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); } return (~c) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 0x0 1x1 gray will be invalid size 0 — set 1x1
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 0;
  // IDAT with a stored empty-ish deflate is skippable for the stripper (it only checks presence)
  const idat = Buffer.from([0x01, 0x00, 0x00, 0xff, 0xff, 0, 0, 0, 0]);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const text = chunk("tEXt", Buffer.from("Comment\0GPSLatitude=37.7749"));
  return Buffer.concat([sig, chunk("IHDR", ihdr), text, chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

test("P2: PNG tEXt / WebP EXIF chunks are stripped", () => {
  const png = pngWithText();
  assert.ok(png.includes(Buffer.from("GPSLatitude")));
  const out = stripPng(png);
  assert.ok(!out.includes(Buffer.from("GPSLatitude")) && !out.includes(Buffer.from("tEXt")));
  assert.ok(out.includes(Buffer.from("IDAT")));

  const exif = Buffer.from("GPS GPSLatitude 37.7749");
  const exifChunk = Buffer.alloc(8 + exif.length + (exif.length & 1));
  exifChunk.write("EXIF", 0); exifChunk.writeUInt32LE(exif.length, 4); exif.copy(exifChunk, 8);
  const vp8 = Buffer.alloc(16); vp8.write("VP8 ", 0); vp8.writeUInt32LE(8, 4);
  const payload = Buffer.concat([vp8, exifChunk]);
  const webp = Buffer.alloc(12 + payload.length);
  webp.write("RIFF", 0); webp.writeUInt32LE(4 + payload.length, 4); webp.write("WEBP", 8); payload.copy(webp, 12);
  assert.ok(hasMetadataMarkers(webp));
  const stripped = stripWebp(webp);
  assert.ok(!stripped.includes(Buffer.from("GPSLatitude")));
  assert.ok(stripped.toString("ascii", 12, 16) === "VP8 ");
});

// P10: analyze attach rejects a path outside the caller's prefix and does not insert a report.
for (const k of ["PII_KEK_B64", "PUBLIC_ID_HMAC_KEY_B64", "BLIND_INDEX_KEY_B64"]) {
  process.env[k] = process.env[k] || crypto.randomBytes(32).toString("base64");
}
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
process.env.AI_ANALYSIS_ENABLED = "true";
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "anthropic-test";
delete process.env.BILLING_ENABLED;

const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };

test("P10: analyze attach rejects a photo path that is not under the caller's prefix and does not store the report", async () => {
  const posts = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url), m = opts.method || "GET";
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) return ok({ id: "u-owner", email: "owner@example.test" });
    if (u.includes("/rest/v1/profiles")) return ok([{ role: "realtor", subscription_status: "active" }]);
    if (u.includes("/rest/v1/inspection_reports") && m === "POST") { posts.push(opts.body); return ok([{ id: "x" }], 201); }
    return ok([]);
  };
  delete require.cache[require.resolve("../api/analyze")];
  const h = require("../api/analyze");
  const res = mkRes();
  await h({
    method: "POST",
    headers: { authorization: "Bearer owner" },
    body: { mode: "analyze", reportText: "Synthetic report text long enough to ingest.", photos: [{ path: "other-user/secret.jpg" }] },
    query: {},
  }, res);
  assert.strictEqual(res.code, 400, JSON.stringify(res.body));
  assert.strictEqual(res.body.code, "PHOTO_PATH_REJECTED");
  assert.deepStrictEqual(posts, []);
});
