// P2 metadata strip + P10 photo path allowlist. Synthetic fixtures only.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { stripImageMetadata, stripJpeg, stripPng, stripWebp, hasMetadataMarkers } = require("../server/privacy/stripImageMeta");
const { isAllowedPhotoPath, allowedPhotoKey, strictPhotoKey, normalizeStoragePath, referenceKeys, parseUtc, MAX_PHOTO_PATH_LEN, MAX_PHOTO_PATHS } = require("../server/privacy/photoPath");

test("normalizeStoragePath (lenient, for references): slash, bucket prefix, URL encoding, ./ ../, backslash, ?query and #fragment collapse to the key", () => {
  const b = "inspection-photos";
  const want = "user-1/old-a.jpg";
  for (const p of ["user-1/old-a.jpg", "/user-1/old-a.jpg", "inspection-photos/user-1/old-a.jpg", "/inspection-photos/user-1/old-a.jpg", "user-1%2Fold-a.jpg", "inspection-photos%2Fuser-1%2Fold-a.jpg",
    "user-1/./old-a.jpg", "./user-1/old-a.jpg", "user-1/x/../old-a.jpg", "user-1\\old-a.jpg", "user-1/old-a.jpg?token=1", "user-1/old-a.jpg#frag", "user-1//old-a.jpg", "inspection-photos\\user-1\\old-a.jpg?v=2#x",
    "https://sb.local/storage/v1/object/sign/inspection-photos/user-1/old-a.jpg?token=abc"]) {
    assert.strictEqual(normalizeStoragePath(p, b), want, p);
  }
  assert.ok(referenceKeys("user-1/old-a.jpg?x=1", b).has("user-1/old-a.jpg?x=1"), "the literal ?-bearing key is also a candidate");
  assert.ok(referenceKeys("user-1/a+b.jpg", b).has("user-1/a+b.jpg") && referenceKeys("user-1/a+b.jpg", b).has("user-1/a b.jpg"));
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

// ── P10 lows: strict attach rules ───────────────────────────────────────────────────────────────────────────────
test("P10 lows: attach rejects ./ ../ backslash ? # empty segments, control chars, fullwidth, over-encoding and over-long paths; canonical key is returned for good ones", () => {
  const ctx = { userId: "u-owner", reportId: "11111111-0000-4000-8000-000000000001", publicId: "rpt_aaaaaaaaaaaaaaaaaaaaaa", bucket: "inspection-photos" };
  const bad = ["u-owner/./a.jpg", "./u-owner/a.jpg", "u-owner/../u-owner/a.jpg", "u-owner/%2e/a.jpg", "u-owner/%2e%2e/u-owner/a.jpg", "u-owner/%252e%252e/u-owner/a.jpg",
    "u-owner\\a.jpg", "u-owner%5Ca.jpg", "u-owner/a.jpg?x=1", "u-owner/a.jpg%3Fx=1", "u-owner/a.jpg#frag", "u-owner/a.jpg%23frag", "u-owner//a.jpg", "u-owner/a\u0000.jpg", "u-owner/a\n.jpg",
    "u-owner/\uff41.jpg", "u-owner\uff0fa.jpg", "u-owner/a.jpg%2525252561", "other-user/a.jpg", "u-owner", "u-owner/", "", "/", "inspection-photos/other/a.jpg",
    "u-owner/" + "a".repeat(MAX_PHOTO_PATH_LEN), 123, null, {}, ["u-owner/a.jpg"]];
  for (const p of bad) assert.strictEqual(allowedPhotoKey(p, ctx), "", JSON.stringify(p).slice(0, 40));
  assert.strictEqual(allowedPhotoKey("u-owner/a.jpg", ctx), "u-owner/a.jpg");
  assert.strictEqual(allowedPhotoKey("/inspection-photos/u-owner/a.jpg", ctx), "u-owner/a.jpg");
  assert.strictEqual(allowedPhotoKey("u-owner%2Fa.jpg", ctx), "u-owner/a.jpg");
  assert.strictEqual(allowedPhotoKey(`${ctx.reportId}/a.jpg`, ctx), `${ctx.reportId}/a.jpg`);
  assert.strictEqual(strictPhotoKey("u/" + "a".repeat(MAX_PHOTO_PATH_LEN - 2)).length, MAX_PHOTO_PATH_LEN, "exactly at the limit is fine");
});

// ── X1/X2/X3: stripper ──────────────────────────────────────────────────────────────────────────────────────────
const seg = (marker, payload) => { const b = Buffer.alloc(4 + payload.length); b[0] = 0xff; b[1] = marker; b.writeUInt16BE(2 + payload.length, 2); payload.copy(b, 4); return b; };
const GPS = Buffer.from("Exif\0\0GPS GPSLatitude=37.7749 GPSLongitude=-122.4194");
const SOF = (m = 0xc0) => seg(m, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
const SOS = seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0]));
const SCAN1 = Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0x00]); // stuffed 0xFF00 and RST0 inside entropy data
const SCAN2 = Buffer.from([0x77, 0x88, 0xff, 0xd1, 0x99]);
const EOI = Buffer.from([0xff, 0xd9]);
const hasGps = (b) => /GPS|Exif|37\.7749|122\.4194/.test(b.toString("latin1"));
const count = (b, bytes) => { let n = 0; for (let i = b.indexOf(bytes); i !== -1; i = b.indexOf(bytes, i + 1)) n++; return n; };

test("X1: JPEG multi-scan (progressive) keeps every scan; metadata between scans and anything after EOI is removed", () => {
  const SOI = Buffer.from([0xff, 0xd8]);
  const trailer = Buffer.concat([seg(0xe1, GPS), SOI, seg(0xe1, GPS), SOF(), SOS, SCAN1, EOI, Buffer.from("trailing GPSLatitude=1")]);
  const j = Buffer.concat([SOI, seg(0xe0, Buffer.from("JFIF\0")), SOF(0xc2), seg(0xc4, Buffer.alloc(17)), SOS, SCAN1,
    seg(0xe1, GPS), seg(0xfe, Buffer.from("GPSLatitude comment")), seg(0xc4, Buffer.alloc(17)), seg(0xe2, Buffer.from("MPF\0GPS")), SOS, SCAN2, EOI, trailer]);
  assert.ok(hasGps(j) && hasMetadataMarkers(j));
  const out = stripImageMetadata(j, "image/jpeg");
  assert.ok(!hasGps(out), "no GPS/EXIF anywhere, including between scans and after EOI");
  assert.strictEqual(count(out, SOS), 2, "both scan headers kept");
  assert.ok(out.includes(SCAN1) && out.includes(SCAN2), "entropy-coded data (incl. 0xFF00 stuffing and RSTn) preserved byte-for-byte");
  assert.strictEqual(count(out, EOI), 1);
  assert.ok(out.subarray(out.length - 2).equals(EOI), "ends at the first EOI");
  assert.ok(!out.includes(Buffer.from("JFIF")) && !out.includes(Buffer.from("MPF")));
  assert.ok(out.equals(stripImageMetadata(out)), "idempotent");
  assert.ok(!hasMetadataMarkers(out));
  assert.throws(() => stripJpeg(Buffer.concat([SOI, SOF(), SOS, SCAN1])), "no EOI: refused (fail closed)");
  assert.throws(() => stripJpeg(Buffer.concat([SOI, Buffer.from([0x00, 0x01]), SOF(), SOS, SCAN1, EOI])), "garbage between segments: refused");
});

function webpChunk(type, payload, pad = 0x41) { const h = Buffer.alloc(8); h.write(type, 0, "ascii"); h.writeUInt32LE(payload.length, 4); return Buffer.concat([h, payload, ...(payload.length & 1 ? [Buffer.from([pad])] : [])]); }
function riff(...chunks) { const body = Buffer.concat(chunks); const h = Buffer.alloc(12); h.write("RIFF", 0, "ascii"); h.writeUInt32LE(4 + body.length, 4); h.write("WEBP", 8, "ascii"); return Buffer.concat([h, body]); }
const vp8x = (flags) => webpChunk("VP8X", Buffer.from([flags, 0xaa, 0xbb, 0xcc, 0, 0, 0, 0, 0, 0]));
const webpChunks = (b) => { const out = []; for (let i = 12; i + 8 <= b.length;) { const len = b.readUInt32LE(i + 4); out.push({ type: b.toString("ascii", i, i + 4), len, payload: b.subarray(i + 8, i + 8 + len), pad: len & 1 ? b[i + 8 + len] : null }); i += 8 + len + (len & 1); } return out; };

test("X2: WebP keeps only an allow-list of chunks; unknown/metadata chunks, nonzero padding and bytes after the RIFF size are dropped", () => {
  const vp8 = webpChunk("VP8 ", Buffer.from("pixel-data-odd"), 0x58).length ? webpChunk("VP8 ", Buffer.from("pixel-data-odd!"), 0x58) : null; // odd length => padded with 'X'
  const w = Buffer.concat([riff(vp8x(0x3c), webpChunk("ICCP", Buffer.from("icc GPS")), webpChunk("GPS ", GPS), webpChunk("C2PA", Buffer.from("manifest GPS")), webpChunk("ALPH", Buffer.from([1, 2, 3])),
    vp8, webpChunk("EXIF", GPS), webpChunk("XMP ", Buffer.from("<x:xmpmeta>GPSLatitude</x:xmpmeta>")), webpChunk("TEXT", Buffer.from("GPSLatitude=1"))), Buffer.from("trailing GPSLatitude after RIFF")]);
  assert.ok(hasGps(w) && hasMetadataMarkers(w));
  const out = stripImageMetadata(w, "image/webp");
  assert.ok(!hasGps(out) && !out.includes(Buffer.from("manifest")) && !out.includes(Buffer.from("icc")));
  assert.deepStrictEqual(webpChunks(out).map((c) => c.type), ["VP8X", "ALPH", "VP8 "], "allow-list only, original order");
  assert.strictEqual(out.readUInt32LE(4) + 8, out.length, "RIFF size matches, nothing after it");
  assert.strictEqual(webpChunks(out)[2].pad, 0, "padding byte rewritten as zero");
  assert.ok(out.equals(stripImageMetadata(out)) && !hasMetadataMarkers(out));
  // animated: nested frame chunks are filtered too
  const anmf = webpChunk("ANMF", Buffer.concat([Buffer.alloc(16), webpChunk("VP8 ", Buffer.from("frame")), webpChunk("EXIF", GPS), webpChunk("UNKN", GPS)]));
  const anim = stripImageMetadata(riff(vp8x(0x02), webpChunk("ANIM", Buffer.alloc(6)), anmf), "image/webp");
  assert.ok(!hasGps(anim));
  assert.deepStrictEqual(webpChunks(anim).map((c) => c.type), ["VP8X", "ANIM", "ANMF"]);
  assert.throws(() => stripWebp(riff(vp8x(0x00))), "no image data: refused");
  assert.throws(() => stripWebp(riff(webpChunk("VP8 ", Buffer.from("zzzzzzzzzzzz"))).subarray(0, 25)), "truncated: refused");
});

test("X3: VP8X flags keep only alpha (0x10) and animation (0x02); ICC 0x20, EXIF 0x08, XMP 0x04 (mask 0x2c) and reserved bits/bytes are cleared", () => {
  const flagsOf = (f) => { const o = stripImageMetadata(riff(vp8x(f), webpChunk("VP8 ", Buffer.from("px"))), "image/webp"); return { flags: webpChunks(o)[0].payload[0], rest: [...webpChunks(o)[0].payload.subarray(1, 4)] }; };
  assert.strictEqual(flagsOf(0x2c).flags, 0x00, "ICC|EXIF|XMP all cleared");
  assert.strictEqual(flagsOf(0x3c).flags, 0x10, "alpha survives");
  assert.strictEqual(flagsOf(0x3e).flags, 0x12, "alpha + animation survive");
  assert.strictEqual(flagsOf(0xff).flags, 0x12, "reserved bits cleared");
  for (const bit of [0x20, 0x08, 0x04]) assert.strictEqual(flagsOf(bit).flags & 0x2c, 0, `bit ${bit.toString(16)}`);
  assert.deepStrictEqual(flagsOf(0xff).rest, [0, 0, 0], "reserved bytes zeroed");
  // canvas size (bytes 4..9) is untouched
  const o = stripImageMetadata(riff(webpChunk("VP8X", Buffer.from([0x2c, 0, 0, 0, 9, 0, 0, 7, 0, 0])), webpChunk("VP8 ", Buffer.from("px"))), "image/webp");
  assert.deepStrictEqual([...webpChunks(o)[0].payload.subarray(4)], [9, 0, 0, 7, 0, 0]);
});

test("PNG: unknown/text/exif chunks and data after IEND are dropped", () => {
  const png = pngWithText();
  const out = stripImageMetadata(Buffer.concat([png, Buffer.from("after IEND GPSLatitude")]), "image/png");
  assert.ok(!hasGps(out) && out.equals(stripPng(png)));
});

test("P10 length limit: analyze attach refuses an over-long path or more than the maximum number of photos and stores nothing", async () => {
  const posts = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url), m = opts.method || "GET";
    const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
    if (u.includes("/auth/v1/user")) return ok({ id: "u-owner", email: "owner@example.test" });
    if (u.includes("/rest/v1/profiles")) return ok([{ role: "realtor", subscription_status: "active" }]);
    if (u.includes("/rest/v1/inspection_reports") && m === "POST") { posts.push(opts.body); return ok([{ id: "x" }], 201); }
    return ok([]);
  };
  const run = async (photos) => { delete require.cache[require.resolve("../api/analyze")]; const res = mkRes(); await require("../api/analyze")({ method: "POST", headers: { authorization: "Bearer owner" }, body: { mode: "analyze", reportText: "Synthetic report text long enough to ingest.", photos }, query: {} }, res); return res; };
  let res = await run([{ path: "u-owner/" + "a".repeat(MAX_PHOTO_PATH_LEN) + ".jpg" }]);
  assert.strictEqual(res.code, 400); assert.strictEqual(res.body.code, "PHOTO_PATH_REJECTED");
  res = await run(Array.from({ length: MAX_PHOTO_PATHS + 1 }, (_, i) => ({ path: `u-owner/${i}.jpg` })));
  assert.strictEqual(res.code, 400); assert.strictEqual(res.body.code, "PHOTO_PATH_REJECTED");
  for (const bad of ["u-owner/./a.jpg", "u-owner\\a.jpg", "u-owner/a.jpg?x=1", "u-owner/a.jpg#f"]) {
    res = await run([{ path: "u-owner/ok.jpg" }, { path: bad }]);
    assert.strictEqual(res.code, 400, bad);
  }
  assert.deepStrictEqual(posts, [], "nothing stored for any rejected request");
});
