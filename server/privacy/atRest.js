// At-rest encryption and share-token hashing. New writes are encrypted/hashed; reads fall back to
// legacy plaintext columns during migration. If a ciphertext is present and decrypt fails, fail closed
// (do not return the plaintext column).
const crypto = require("crypto");

const analysisAad = (id) => `inspection_reports:${id}:analysis_data`;
const excerptAad = (id) => `inspection_reports:${id}:report_text_excerpt`;
const shareEmailAad = (id) => `report_shares:${id}:recipient_email`;
const sendEmailAad = (id) => `email_sends:${id}:recipient_email`;

function cryptoMod() { return require("./crypto"); }

function encryptJson(value, aad) {
  return cryptoMod().encryptField(JSON.stringify(value == null ? null : value), aad);
}
function decryptJson(enc, aad) {
  const { decryptField } = cryptoMod();
  const raw = decryptField(typeof enc === "string" ? JSON.parse(enc) : enc, aad);
  return JSON.parse(raw);
}

// Prefer ciphertext; fall back to plaintext only when no enc column is present.
function readEncrypted(enc, plaintext, aad) {
  if (enc) {
    try { return decryptJson(enc, aad); }
    catch (_) { return undefined; } // fail closed: caller must not use plaintext
  }
  return plaintext;
}

function readAnalysisData(row) {
  if (!row) return null;
  const v = readEncrypted(row.analysis_data_enc, row.analysis_data, analysisAad(row.id));
  return v === undefined ? null : v;
}

function writeAnalysisData(id, analysis) {
  return {
    analysis_data_enc: encryptJson(analysis, analysisAad(id)),
    analysis_data: null,
  };
}

function readExcerpt(row) {
  if (!row) return null;
  const v = readEncrypted(row.report_text_excerpt_enc, row.report_text_excerpt, excerptAad(row.id));
  return v === undefined ? null : v;
}

function writeExcerpt(id, text) {
  if (text == null || text === "") return { report_text_excerpt_enc: null, report_text_excerpt: null };
  return {
    report_text_excerpt_enc: encryptJson(String(text), excerptAad(id)),
    report_text_excerpt: null,
  };
}

function hashShareToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function writeShareToken(token) {
  return { token_hash: hashShareToken(token), token: null };
}

function writeRecipientEmail(id, email, kind = "share") {
  const aad = kind === "send" ? sendEmailAad(id) : shareEmailAad(id);
  const v = email ? String(email).toLowerCase() : "";
  // recipient_email_hash: blind index (HMAC) so deletion requests can find encrypted shares by address.
  if (!v) return { recipient_email_enc: null, recipient_email: null, recipient_email_hash: null };
  return { recipient_email_enc: encryptJson(v, aad), recipient_email: null, recipient_email_hash: cryptoMod().blindIndex(v) };
}

function readRecipientEmail(row, kind = "share") {
  if (!row) return "";
  const aad = kind === "send" ? sendEmailAad(row.id) : shareEmailAad(row.id);
  const v = readEncrypted(row.recipient_email_enc, row.recipient_email, aad);
  return v == null || v === undefined ? "" : String(v).toLowerCase();
}

// Hydrate a report row for view serializers: decrypt analysis, never leave vault columns on the object.
function hydrateReportSecrets(row) {
  if (!row || typeof row !== "object") return row;
  const analysis = readAnalysisData(row);
  const { analysis_data_enc, report_text_excerpt_enc, ...rest } = row;
  return { ...rest, analysis_data: analysis };
}

module.exports = {
  analysisAad, excerptAad, shareEmailAad, sendEmailAad,
  readAnalysisData, writeAnalysisData, readExcerpt, writeExcerpt,
  hashShareToken, writeShareToken, writeRecipientEmail, readRecipientEmail,
  hydrateReportSecrets,
};
