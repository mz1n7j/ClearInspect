// Application-level encryption for objects in the private photo bucket (on top of Supabase's disk encryption).
// New uploads are envelope-encrypted before they leave the server (see crypto.encryptBytes) and stored as
// application/octet-stream under the SAME object key as before, so report_photos paths never change.
// Readers sniff the "ITE1" magic: encrypted objects are decrypted server-side; legacy plaintext images
// (uploaded before this change, until scripts/encrypt-stored-uploads.js is run) are still served via signed URL.
const { encryptBytes, decryptBytes, isEncryptedBlob, photoAad } = require("./crypto");

const EXT_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const typeFromPath = (path) => EXT_TYPES[String(path).split(".").pop().toLowerCase()] || null;
const encPath = (bucket, path) => `${encodeURIComponent(bucket)}/${String(path).split("/").map(encodeURIComponent).join("/")}`;
const H = (SK, extra) => ({ apikey: SK, Authorization: `Bearer ${SK}`, ...extra });

// Throws if PII_KEK_B64 is missing/invalid (fail closed: never store a plaintext fallback).
function assertEncryptionReady() { encryptBytes(Buffer.from("probe"), "probe"); }

// Upload (create or replace) an encrypted object. Returns true on success.
async function putEncrypted(SB, SK, bucket, path, bytes, { upsert = false } = {}) {
  const body = encryptBytes(bytes, photoAad(path));
  const r = await fetch(`${SB}/storage/v1/object/${encPath(bucket, path)}`, {
    method: upsert ? "PUT" : "POST",
    headers: H(SK, { "Content-Type": "application/octet-stream", "x-upsert": upsert ? "true" : "false" }),
    body,
  });
  return r.ok;
}

async function getObject(SB, SK, bucket, path) {
  try {
    const r = await fetch(`${SB}/storage/v1/object/authenticated/${encPath(bucket, path)}`, { headers: H(SK) });
    if (!r.ok) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch (_) { return null; }
}

// Returns { encrypted, bytes, contentType } for a decryptable encrypted object OR a legacy plaintext one (bytes served
// by the caller only after metadata stripping); null when the object is missing/not downloadable, or is encrypted but
// fails to decrypt (never exposed).
async function readPhoto(SB, SK, bucket, path) {
  const blob = await getObject(SB, SK, bucket, path);
  if (!blob) return null;
  const contentType = typeFromPath(path) || "image/jpeg";
  if (!isEncryptedBlob(blob)) return { encrypted: false, bytes: blob, contentType };
  try { return { encrypted: true, bytes: decryptBytes(blob, photoAad(path)), contentType }; }
  catch (_) { return null; }
}

module.exports = { putEncrypted, getObject, readPhoto, assertEncryptionReady, typeFromPath, encPath };
