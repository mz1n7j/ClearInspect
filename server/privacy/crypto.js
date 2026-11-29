// Envelope encryption + pseudonymous IDs. No PII ever stored in plaintext at rest outside `quarantine`.
// Keys (env, never committed): PII_KEK_B64 (32B key-encryption key; in prod fetched/unwrapped via a KMS - AWS KMS/GCP KMS/Vault Transit -
// with the env var holding only the wrapped KEK or KMS key id), PUBLIC_ID_HMAC_KEY_B64 (32B), BLIND_INDEX_KEY_B64 (32B).
const crypto = require("crypto");
const key = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} not configured`); // fail closed: never fall back to plaintext
  const b = Buffer.from(v, "base64");
  if (b.length !== 32) throw new Error(`${name} must be 32 bytes`);
  return b;
};
const b64 = (b) => b.toString("base64");

// Field-level: random DEK per record, DEK wrapped by KEK. Store {v,ct,iv,tag,wdek,wiv,wtag}.
function encryptField(plaintext, aad = "") {
  const dek = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", dek, iv); c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(String(plaintext), "utf8"), c.final()]);
  const tag = c.getAuthTag();
  const wiv = crypto.randomBytes(12), w = crypto.createCipheriv("aes-256-gcm", key("PII_KEK_B64"), wiv);
  const wdek = Buffer.concat([w.update(dek), w.final()]);
  return { v: 1, ct: b64(ct), iv: b64(iv), tag: b64(tag), wdek: b64(wdek), wiv: b64(wiv), wtag: b64(w.getAuthTag()) };
}
function decryptField(e, aad = "") {
  const u = crypto.createDecipheriv("aes-256-gcm", key("PII_KEK_B64"), Buffer.from(e.wiv, "base64"));
  u.setAuthTag(Buffer.from(e.wtag, "base64"));
  const dek = Buffer.concat([u.update(Buffer.from(e.wdek, "base64")), u.final()]);
  const d = crypto.createDecipheriv("aes-256-gcm", dek, Buffer.from(e.iv, "base64"));
  d.setAAD(Buffer.from(aad)); d.setAuthTag(Buffer.from(e.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(e.ct, "base64")), d.final()]).toString("utf8");
}
// Deterministic blind index for exact-match lookups on encrypted fields (e.g. license no.) without storing plaintext.
const blindIndex = (value) => crypto.createHmac("sha256", key("BLIND_INDEX_KEY_B64")).update(String(value).trim().toLowerCase()).digest("hex");
// Pseudonymous public ID: stable, non-reversible, not derivable from DB primary keys or license numbers.
const publicId = (prefix, internalId) =>
  `${prefix}_${crypto.createHmac("sha256", key("PUBLIC_ID_HMAC_KEY_B64")).update(String(internalId)).digest("base64url").slice(0, 22)}`;

module.exports = { encryptField, decryptField, blindIndex, publicId };
