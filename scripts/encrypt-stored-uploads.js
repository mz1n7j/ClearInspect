#!/usr/bin/env node
// Backfill: envelope-encrypt EXISTING plaintext objects in the private storage buckets, in place (same object key,
// so report_photos / quarantine_ingest paths do not change). New uploads are already encrypted by api/template.js.
// DO NOT RUN until migration 0008 is applied (the bucket must accept application/octet-stream) and the code that
// decrypts on read (api/template.js get_photos) is deployed; otherwise photos would stop rendering.
//
// Usage:
//   node scripts/encrypt-stored-uploads.js                       # dry-run: counts only, no writes
//   node scripts/encrypt-stored-uploads.js --execute             # encrypt in place
//   node scripts/encrypt-stored-uploads.js --execute --buckets inspection-photos,quarantine-raw --env-file <path>
//
// Legacy stripping (P2): every IMAGE is stripped of EXIF/GPS/XMP/ICC/comments (and trailing data) before it is encrypted,
// and images that are already encrypted are decrypted, stripped and re-encrypted if they still carry metadata. An image
// that cannot be parsed is left untouched and counted as failed (never encrypted unstripped). PDFs are not images and
// are encrypted as-is. `has_metadata` counts images whose bytes change when stripped (dry-run and execute).
//
// Safety: objects already starting with the "ITE1" magic are skipped (idempotent, resumable). For each object the
// ciphertext is round-trip-checked in memory BEFORE overwriting, and after the overwrite it is downloaded, decrypted
// and compared by SHA-256 with the original; on any mismatch the original bytes are restored and the object is
// counted as failed. Buckets that do not exist are skipped. Output is counts only: never object keys, user ids,
// image bytes, keys or ciphertext.
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_KEY, PII_KEK_B64 (env or --env-file).

const fs = require("fs");
const crypto = require("crypto");
const { encryptBytes, decryptBytes, isEncryptedBlob, photoAad } = require("../server/privacy/crypto");
const { stripImageMetadata } = require("../server/privacy/stripImageMeta");

const PAGE = 500;
const MAX_OBJECT_BYTES = 12 * 1024 * 1024;
const TYPE_BY_EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf" };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const keyUrl = (SB, kind, bucket, path) => `${SB}/storage/v1/object/${kind ? kind + "/" : ""}${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`;

function parseArgs(argv) {
  const o = { execute: false, buckets: [process.env.INSPECTION_PHOTO_BUCKET || "inspection-photos", process.env.QUARANTINE_RAW_BUCKET || "quarantine-raw"] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--execute") o.execute = true;
    else if (a === "--buckets") o.buckets = String(argv[++i] || "").split(",").map((s) => s.trim()).filter((s) => /^[a-z0-9._-]{3,63}$/.test(s));
    else if (a === "--env-file") o.envFile = argv[++i];
    else throw new Error("UNKNOWN_ARGUMENT");
  }
  if (!o.buckets.length) throw new Error("NO_BUCKETS");
  return o;
}

function loadEnvFile(file) {
  if (!file) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

async function listAll(SB, H, bucket) {
  const out = []; // { path, mimetype }
  const walk = async (prefix, depth) => {
    for (let page = 0; page < 200; page++) {
      const r = await fetch(`${SB}/storage/v1/object/list/${encodeURIComponent(bucket)}`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ prefix, limit: PAGE, offset: page * PAGE }) });
      if (r.status === 404 || r.status === 400) { const e = new Error("NO_BUCKET"); e.code = "NO_BUCKET"; throw e; }
      if (!r.ok) throw new Error("LIST_FAILED");
      const entries = await r.json();
      for (const e of entries) {
        const full = prefix ? `${prefix}/${e.name}` : e.name;
        if (!e.id) { if (depth < 4) await walk(full, depth + 1); continue; }
        out.push({ path: full, mimetype: e.metadata && e.metadata.mimetype });
      }
      if (entries.length < PAGE) break;
    }
  };
  await walk("", 0);
  return out;
}

async function run(opts, log = (s) => process.stdout.write(s + "\n")) {
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) throw new Error("SUPABASE_NOT_CONFIGURED");
  try { encryptBytes(Buffer.from("probe"), "probe"); } catch (_) { throw new Error("PII_KEK_B64_NOT_CONFIGURED"); }
  const H = { apikey: SK, Authorization: `Bearer ${SK}` };
  const S = { mode: opts.execute ? "execute" : "dry-run", buckets: {}, failed: 0 };
  for (const bucket of opts.buckets) {
    const B = { scanned: 0, already_encrypted: 0, to_encrypt: 0, encrypted: 0, has_metadata: 0, restripped: 0, skipped_too_large: 0, failed: 0 };
    let objs;
    try { objs = await listAll(SB, H, bucket); } catch (e) { if (e.code === "NO_BUCKET") { S.buckets[bucket] = { missing: true }; continue; } throw e; }
    const ns = bucket === (process.env.INSPECTION_PHOTO_BUCKET || "inspection-photos") ? undefined : bucket;
    const put = (path, body, type) => fetch(keyUrl(SB, "", bucket, path), { method: "PUT", headers: { ...H, "Content-Type": type, "x-upsert": "true" }, body });
    for (const o of objs) {
      B.scanned++;
      const r = await fetch(keyUrl(SB, "authenticated", bucket, o.path), { headers: H });
      if (!r.ok) { B.failed++; continue; }
      const orig = Buffer.from(await r.arrayBuffer());
      const aad = photoAad(o.path, ns);
      const origType = o.mimetype || TYPE_BY_EXT[o.path.split(".").pop().toLowerCase()] || "application/octet-stream";
      const isImage = /^image\//.test(origType) || /\.(?:jpe?g|png|webp)$/i.test(o.path);
      const encrypted = isEncryptedBlob(orig);
      if (orig.length > MAX_OBJECT_BYTES) { B.skipped_too_large++; continue; }
      let plain = orig;
      if (encrypted) {
        B.already_encrypted++;
        if (!isImage) continue;
        try { plain = decryptBytes(orig, aad); } catch (_) { B.failed++; continue; }
      } else B.to_encrypt++;
      let clean = plain;
      if (isImage) {
        try { clean = stripImageMetadata(plain, origType); } catch (_) { B.failed++; continue; } // unparseable: leave as is
        if (!clean.equals(plain)) B.has_metadata++;
      }
      const changed = !encrypted || !clean.equals(plain);
      if (!opts.execute || !changed) continue;
      try {
        const blob = encryptBytes(clean, aad);
        if (sha(decryptBytes(blob, aad)) !== sha(clean)) throw new Error("preflight");
        const wrote = await put(o.path, blob, "application/octet-stream");
        if (!wrote.ok) throw new Error("put");
        const back = await fetch(keyUrl(SB, "authenticated", bucket, o.path), { headers: H });
        let ok = false;
        if (back.ok) { try { ok = sha(decryptBytes(Buffer.from(await back.arrayBuffer()), aad)) === sha(clean); } catch (_) { ok = false; } }
        if (!ok) { await put(o.path, orig, encrypted ? "application/octet-stream" : origType); throw new Error("verify"); } // restore the original bytes
        if (encrypted) B.restripped++; else B.encrypted++;
      } catch (_) { B.failed++; }
    }
    S.buckets[bucket] = B; S.failed += B.failed;
  }
  log(JSON.stringify(S));
  return S;
}

async function main(argv = process.argv.slice(2)) {
  try { const o = parseArgs(argv); loadEnvFile(o.envFile); const S = await run(o); process.exitCode = S.failed ? 4 : 0; }
  catch (e) { process.stderr.write(JSON.stringify({ error: String((e && e.message) || "ERROR").replace(/[^A-Z0-9_]/g, "").slice(0, 60) || "ERROR" }) + "\n"); process.exitCode = 1; }
}

module.exports = { parseArgs, run, listAll, main };
if (require.main === module) main();
