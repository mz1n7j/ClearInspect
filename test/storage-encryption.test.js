// Application-level encryption of uploads (envelope encryption via server/privacy/crypto) + the in-place backfill
// script. Synthetic bytes only; Supabase storage is an in-memory stub.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
const { encryptBytes, decryptBytes, isEncryptedBlob, photoAad } = require("../server/privacy/crypto");

// Minimal structurally valid 1x1 JPEG (SOI + SOF0 + SOS + EOI). Optional APP1 EXIF/GPS for P2.
function makeJpeg({ gps = false } = {}) {
  const sofSos = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x00,
    0xff, 0xd9,
  ]);
  if (!gps) return Buffer.concat([Buffer.from([0xff, 0xd8]), sofSos]);
  const exif = Buffer.from("Exif\0\0MM\0\x2aGPS GPSLatitude 37.7749 GPSLongitude -122.4194", "latin1");
  const app1 = Buffer.alloc(4 + exif.length);
  app1[0] = 0xff; app1[1] = 0xe1;
  app1.writeUInt16BE(2 + exif.length, 2);
  exif.copy(app1, 4);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sofSos]);
}
const JPEG = makeJpeg();
const dataUrl = (b = JPEG, t = "image/jpeg") => `data:${t};base64,${b.toString("base64")}`;

test("encryptBytes/decryptBytes: round trip, magic header, AAD binding, tamper and truncation detection", () => {
  const blob = encryptBytes(JPEG, "k1");
  assert.ok(isEncryptedBlob(blob) && !blob.includes(Buffer.from("synthetic-jpeg-bytes")), "ciphertext carries no plaintext");
  assert.ok(!isEncryptedBlob(JPEG), "plaintext images are never mistaken for encrypted blobs");
  assert.ok(decryptBytes(blob, "k1").equals(JPEG));
  assert.throws(() => decryptBytes(blob, "other-key"), "bound to the object key");
  const t = Buffer.from(blob); t[t.length - 1] ^= 1;
  assert.throws(() => decryptBytes(t, "k1"), "tampered ciphertext rejected");
  assert.throws(() => decryptBytes(blob.subarray(0, 20), "k1"));
  assert.notDeepStrictEqual(encryptBytes(JPEG, "k1"), blob, "fresh DEK/IV per object");
  assert.strictEqual(photoAad("u/a.jpg"), "inspection-photos:u/a.jpg");
});

function installStorage(store, { puts = [] } = {}) {
  const reply = (j, s = 200) => ({ ok: s < 400, status: s, text: async () => JSON.stringify(j), json: async () => j });
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url)); const m = opts.method || "GET";
    if (u.includes("/auth/v1/user")) { const t = String((opts.headers || {}).Authorization || "").replace(/^Bearer /, ""); return t === "owner" ? reply({ id: "u-owner", email: "owner@example.test" }) : reply({}, 401); }
    if (u.includes("/rest/v1/profiles")) return reply([{ role: "realtor" }]);
    if (u.includes("/rest/v1/inspection_reports")) return reply(store.reports || []);
    let mm = u.match(/\/storage\/v1\/object\/authenticated\/([^/]+)\/(.+)$/);
    if (mm && m === "GET") { const o = store.objects[`${mm[1]}/${mm[2]}`]; return o ? { ok: true, status: 200, arrayBuffer: async () => o.bytes.buffer.slice(o.bytes.byteOffset, o.bytes.byteOffset + o.bytes.length) } : reply({}, 404); }
    if (u.includes("/storage/v1/object/sign/")) return reply({ signedURL: "/object/sign/signed-legacy" });
    mm = u.match(/\/storage\/v1\/object\/list\/([^/?]+)/);
    if (mm) {
      if (!store.buckets.includes(mm[1])) return reply({ error: "Bucket not found" }, 404);
      const body = JSON.parse(opts.body); const entries = new Map();
      for (const [k, o] of Object.entries(store.objects)) {
        if (!k.startsWith(mm[1] + "/")) continue; const p = k.slice(mm[1].length + 1);
        if (body.prefix && !p.startsWith(body.prefix + "/")) continue;
        const rest = body.prefix ? p.slice(body.prefix.length + 1) : p; const [head, ...tail] = rest.split("/");
        entries.set(head, tail.length ? { name: head, id: null } : { name: head, id: "id-" + head, metadata: { mimetype: o.type } });
      }
      return reply([...entries.values()].slice(body.offset, body.offset + body.limit));
    }
    mm = u.match(/\/storage\/v1\/object\/([^/]+)\/(.+)$/);
    if (mm && (m === "POST" || m === "PUT")) {
      const key = `${mm[1]}/${mm[2]}`; puts.push({ key, m, type: opts.headers["Content-Type"] });
      if (store.failPutFor && store.failPutFor(key, puts.length)) return reply({}, 500);
      let bytes = Buffer.from(opts.body);
      if (store.corruptPut && isEncryptedBlob(bytes)) { bytes = Buffer.from(bytes); bytes[bytes.length - 1] ^= 1; }
      store.objects[key] = { bytes, type: opts.headers["Content-Type"] }; return reply({ Key: key });
    }
    return reply([]);
  };
}
const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };
async function call(body, headers = { authorization: "Bearer owner" }) {
  delete require.cache[require.resolve("../api/template")];
  const h = require("../api/template"); const res = mkRes();
  await h({ method: "POST", body, headers, query: {} }, res); return res;
}

test("template.upload_photo stores ciphertext (octet-stream), never the plaintext image, and returns a data-URL preview + path", async () => {
  const store = { buckets: ["inspection-photos"], objects: {} }; const puts = [];
  installStorage(store, { puts });
  const res = await call({ action: "upload_photo", dataUrl: dataUrl() });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.match(res.body.path, /^u-owner\/\d+-[a-z0-9]+\.jpg$/);
  assert.strictEqual(res.body.url, dataUrl());
  assert.strictEqual(puts.length, 1); assert.strictEqual(puts[0].type, "application/octet-stream");
  const stored = store.objects[`inspection-photos/${res.body.path}`].bytes;
  assert.ok(isEncryptedBlob(stored) && !stored.includes(JPEG.subarray(4)), "stored bytes are ciphertext");
  assert.ok(decryptBytes(stored, photoAad(res.body.path)).equals(JPEG));
  assert.strictEqual(res.headers["Cache-Control"], "no-store");
});

test("template.upload_photo fails closed when the encryption key is missing: nothing is stored", async () => {
  const store = { buckets: ["inspection-photos"], objects: {} }; const puts = [];
  installStorage(store, { puts });
  const saved = process.env.PII_KEK_B64; delete process.env.PII_KEK_B64;
  try {
    const res = await call({ action: "upload_photo", dataUrl: dataUrl() });
    assert.strictEqual(res.code, 503);
    assert.deepStrictEqual(puts, []);
    assert.deepStrictEqual(Object.keys(store.objects), []);
  } finally { process.env.PII_KEK_B64 = saved; }
});

test("template.upload_photo still rejects SVG / non-image / oversize before any storage call", async () => {
  const puts = []; installStorage({ buckets: [], objects: {} }, { puts });
  assert.strictEqual((await call({ action: "upload_photo", dataUrl: dataUrl(Buffer.from("<svg/>"), "image/svg+xml") })).code, 400);
  assert.strictEqual((await call({ action: "upload_photo", dataUrl: "data:text/plain;base64,AAAA" })).code, 400);
  assert.deepStrictEqual(puts, []);
});

const PUBLIC_REPORT = { id: "66666666-0000-4000-8000-000000000006", public_id: "rpt_x", submitted_by: "u-owner", report_photos: [] };
test("template.get_photos decrypts encrypted objects server-side (data URL), signs legacy plaintext ones, never exposes undecryptable ones", async () => {
  const enc = (path, bytes) => ({ bytes: encryptBytes(bytes, photoAad(path)), type: "application/octet-stream" });
  const store = { buckets: ["inspection-photos"], objects: {}, reports: [] };
  store.objects["inspection-photos/u/new.jpg"] = enc("u/new.jpg", JPEG);
  store.objects["inspection-photos/u/legacy.jpg"] = { bytes: JPEG, type: "image/jpeg" };
  store.objects["inspection-photos/u/swapped.jpg"] = enc("u/other-key.jpg", JPEG); // ciphertext moved to another key
  store.reports = [{ ...PUBLIC_REPORT, report_photos: [{ path: "u/new.jpg", section: "Roof" }, { path: "u/legacy.jpg" }, { path: "u/swapped.jpg" }] }];
  installStorage(store);
  const res = await call({ action: "get_photos", reportId: "66666666-0000-4000-8000-000000000006" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.photos.length, 2, "tampered/moved ciphertext is dropped");
  assert.strictEqual(res.body.photos[0].url, dataUrl()); assert.strictEqual(res.body.photos[0].section, "Roof");
  assert.match(res.body.photos[1].url, /signed-legacy/);
  assert.ok(!JSON.stringify(res.body).includes("ITE1"));
});

test("template.get_photos pages by byte budget (next_offset) so a response never exceeds the platform limit", async () => {
  const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(1_400_000)]);
  const store = { buckets: ["inspection-photos"], objects: {}, reports: [] };
  const photos = [];
  for (let i = 0; i < 4; i++) { const p = `u/big${i}.jpg`; store.objects[`inspection-photos/${p}`] = { bytes: encryptBytes(big, photoAad(p)), type: "application/octet-stream" }; photos.push({ path: p }); }
  store.reports = [{ ...PUBLIC_REPORT, report_photos: photos }];
  installStorage(store);
  const id = "66666666-0000-4000-8000-000000000006";
  let res = await call({ action: "get_photos", reportId: id });
  assert.strictEqual(res.body.photos.length, 1); assert.strictEqual(res.body.truncated, true); assert.strictEqual(res.body.next_offset, 1);
  const seen = [];
  let off = 0;
  for (let guard = 0; guard < 10; guard++) { res = await call({ action: "get_photos", reportId: id, offset: off }); seen.push(...res.body.photos); if (!res.body.truncated) break; off = res.body.next_offset; }
  assert.strictEqual(seen.length, 4);
});

// ── backfill script ─────────────────────────────────────────────────────────────────────────────────
const { run: backfill, parseArgs: bfArgs } = require("../scripts/encrypt-stored-uploads");
function bfStore() {
  const s = { buckets: ["inspection-photos", "quarantine-raw"], objects: {} };
  s.objects["inspection-photos/u1/a.jpg"] = { bytes: JPEG, type: "image/jpeg" };
  s.objects["inspection-photos/u1/b.png"] = { bytes: Buffer.concat([Buffer.from([0x89, 0x50]), Buffer.from("png-bytes")]), type: "image/png" };
  s.objects["inspection-photos/u2/done.jpg"] = { bytes: encryptBytes(JPEG, photoAad("u2/done.jpg")), type: "application/octet-stream" };
  s.objects["quarantine-raw/q/raw.pdf"] = { bytes: Buffer.from("%PDF-synthetic"), type: "application/pdf" };
  return s;
}
const quiet = () => {};

test("backfill dry-run: counts only, no writes", async () => {
  const store = bfStore(); const puts = []; installStorage(store, { puts });
  const out = []; const S = await backfill(bfArgs([]), (s) => out.push(s));
  assert.strictEqual(S.mode, "dry-run");
  assert.deepStrictEqual(S.buckets["inspection-photos"], { scanned: 3, already_encrypted: 1, to_encrypt: 2, encrypted: 0, skipped_too_large: 0, failed: 0 });
  assert.strictEqual(S.buckets["quarantine-raw"].to_encrypt, 1);
  assert.deepStrictEqual(puts, []);
  assert.ok(!/u1|a\.jpg|\.pdf/.test(out.join("")), "no object keys in output");
});

test("backfill --execute encrypts in place (same keys), is idempotent, skips missing buckets", async () => {
  const store = bfStore(); store.buckets = ["inspection-photos"]; installStorage(store);
  const S = await backfill(bfArgs(["--execute"]), quiet);
  assert.strictEqual(S.buckets["inspection-photos"].encrypted, 2);
  assert.deepStrictEqual(S.buckets["quarantine-raw"], { missing: true });
  for (const k of ["u1/a.jpg", "u1/b.png"]) {
    const o = store.objects[`inspection-photos/${k}`];
    assert.ok(isEncryptedBlob(o.bytes)); assert.strictEqual(o.type, "application/octet-stream");
    assert.ok(decryptBytes(o.bytes, photoAad(k)).length > 0);
  }
  assert.ok(decryptBytes(store.objects["inspection-photos/u1/a.jpg"].bytes, photoAad("u1/a.jpg")).equals(JPEG));
  const again = await backfill(bfArgs(["--execute"]), quiet);
  assert.strictEqual(again.buckets["inspection-photos"].encrypted, 0); assert.strictEqual(again.buckets["inspection-photos"].already_encrypted, 3);
});

test("backfill restores the original bytes when post-write verification fails", async () => {
  const store = bfStore(); store.buckets = ["inspection-photos"]; store.corruptPut = true; installStorage(store);
  const origA = Buffer.from(store.objects["inspection-photos/u1/a.jpg"].bytes);
  const S = await backfill(bfArgs(["--execute", "--buckets", "inspection-photos"]), quiet);
  assert.strictEqual(S.buckets["inspection-photos"].failed, 2); assert.strictEqual(S.failed, 2);
  // the restore PUT is stored through the corrupting stub only if it is an encrypted blob; plaintext restore is intact
  assert.ok(store.objects["inspection-photos/u1/a.jpg"].bytes.equals(origA));
  assert.strictEqual(store.objects["inspection-photos/u1/a.jpg"].type, "image/jpeg");
});

test("backfill refuses to run without the key and validates bucket names", async () => {
  const saved = process.env.PII_KEK_B64; delete process.env.PII_KEK_B64;
  try { await assert.rejects(() => backfill(bfArgs([]), quiet), /PII_KEK_B64_NOT_CONFIGURED/); } finally { process.env.PII_KEK_B64 = saved; }
  assert.throws(() => bfArgs(["--buckets", "../etc"]), /NO_BUCKETS/);
});

const { stripImageMetadata, hasMetadataMarkers } = require("../server/privacy/stripImageMeta");

test("P2: stripImageMetadata removes EXIF/GPS from a tagged JPEG and upload_photo encrypts the stripped bytes", async () => {
  const tagged = makeJpeg({ gps: true });
  assert.ok(tagged.includes(Buffer.from("GPSLatitude")) && hasMetadataMarkers(tagged));
  const clean = stripImageMetadata(tagged, "image/jpeg");
  assert.ok(!clean.includes(Buffer.from("GPS")) && !clean.includes(Buffer.from("Exif")) && !clean.includes(Buffer.from("GPSLatitude")));
  assert.ok(!hasMetadataMarkers(clean));
  assert.ok(clean[0] === 0xff && clean[1] === 0xd8);

  const store = { buckets: ["inspection-photos"], objects: {} }; const puts = [];
  installStorage(store, { puts });
  const res = await call({ action: "upload_photo", dataUrl: dataUrl(tagged) });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  const stored = store.objects[`inspection-photos/${res.body.path}`].bytes;
  const plain = decryptBytes(stored, photoAad(res.body.path));
  assert.ok(!plain.includes(Buffer.from("GPSLatitude")) && !plain.includes(Buffer.from("Exif")));
  assert.ok(!Buffer.from(res.body.url.split(",")[1], "base64").includes(Buffer.from("GPSLatitude")), "preview is stripped too");
});

test("get_photos with the encryption key missing returns 503, not an empty 200", async () => {
  const store = { buckets: ["inspection-photos"], objects: {}, reports: [{ ...PUBLIC_REPORT, report_photos: [] }] };
  installStorage(store);
  const saved = process.env.PII_KEK_B64; delete process.env.PII_KEK_B64;
  try {
    const res = await call({ action: "get_photos", reportId: "66666666-0000-4000-8000-000000000006" });
    assert.strictEqual(res.code, 503);
    assert.notStrictEqual(res.code, 200);
    assert.ok(!res.body || !Array.isArray(res.body.photos) || res.body.error || res.body.code === "PRIVACY_KEYS_MISSING");
  } finally { process.env.PII_KEK_B64 = saved; }
});
