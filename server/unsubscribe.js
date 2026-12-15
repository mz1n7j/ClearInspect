// Outreach unsubscribe helpers (CAN-SPAM): suppression-list access + HMAC-signed, non-expiring unsubscribe tokens.
// Only the email's BLIND INDEX is ever stored or put in a URL; the plaintext address never is.
// Key: derived from the existing BLIND_INDEX_KEY_B64 with a distinct label, so no new env var is needed.
// Fails closed (throws) when that key is missing or malformed.
const crypto = require("crypto");
const { blindIndex } = require("./privacy/crypto");

const UNSUBSCRIBE_BASE = "https://www.inspectortrust.com/api/unsubscribe";
const UNSUB_TAG = "{{UNSUBSCRIBE_URL}}";
const TOKEN_VERSION = 1;
const SOURCES = ["one_click", "link", "admin", "bounce", "complaint"];
const REASON_FOR_SOURCE = { one_click: "unsubscribe", link: "unsubscribe", admin: "admin_request", bounce: "bounce", complaint: "complaint" };

function tokenKey() {
  const v = process.env.BLIND_INDEX_KEY_B64;
  if (!v) throw new Error("BLIND_INDEX_KEY_B64 not configured");
  const b = Buffer.from(v, "base64");
  if (b.length !== 32) throw new Error("BLIND_INDEX_KEY_B64 must be 32 bytes");
  return crypto.createHmac("sha256", b).update("inspectortrust:outreach-unsubscribe-token:v1").digest();
}

// token = base64url(0x01 | bidx(32 bytes) | issuedAt(uint32 BE seconds)) + "." + base64url(HMAC-SHA256(key, payload)). No expiry.
function makeToken(bidx, now = Date.now()) {
  if (!/^[0-9a-f]{64}$/.test(String(bidx))) throw new Error("bad blind index");
  const payload = Buffer.alloc(37);
  payload[0] = TOKEN_VERSION;
  Buffer.from(bidx, "hex").copy(payload, 1);
  payload.writeUInt32BE(Math.floor(now / 1000) >>> 0, 33);
  const mac = crypto.createHmac("sha256", tokenKey()).update(payload).digest();
  return payload.toString("base64url") + "." + mac.toString("base64url");
}

// Returns { bidx, issuedAt } for a genuine token, otherwise null. Throws only when the server key is not configured.
function verifyToken(token) {
  const key = tokenKey();
  if (typeof token !== "string" || token.length < 20 || token.length > 200 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  const [p, m] = token.split(".");
  const payload = Buffer.from(p, "base64url"), mac = Buffer.from(m, "base64url");
  if (payload.length !== 37 || mac.length !== 32 || payload[0] !== TOKEN_VERSION) return null;
  const expected = crypto.createHmac("sha256", key).update(payload).digest();
  if (!crypto.timingSafeEqual(mac, expected)) return null;
  return { bidx: payload.subarray(1, 33).toString("hex"), issuedAt: payload.readUInt32BE(33) };
}

const unsubscribeUrl = (token) => `${UNSUBSCRIBE_BASE}?t=${token}`;
const emailBidx = (email) => blindIndex(email);

const sbHeaders = (SK, extra = {}) => ({ apikey: SK, Authorization: `Bearer ${SK}`, ...extra });

// Idempotent insert: an existing row is left untouched. Throws on any failure.
async function addSuppression(SB, SK, bidx, source) {
  if (!SOURCES.includes(source)) throw new Error("bad source");
  const r = await fetch(`${SB}/rest/v1/email_suppressions?on_conflict=email_bidx`, {
    method: "POST",
    headers: sbHeaders(SK, { "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" }),
    body: JSON.stringify({ email_bidx: bidx, reason: REASON_FOR_SOURCE[source], source }),
  });
  if (!r.ok) throw new Error(`suppression insert ${r.status}`);
}

// Returns Set of suppressed blind indexes among `bidxs`. Throws on any failure (callers must fail closed).
async function findSuppressed(SB, SK, bidxs) {
  const out = new Set();
  const list = [...new Set(bidxs)];
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    const r = await fetch(`${SB}/rest/v1/email_suppressions?select=email_bidx&email_bidx=in.(${part.join(",")})`, { headers: sbHeaders(SK) });
    if (!r.ok) throw new Error(`suppression lookup ${r.status}`);
    const rows = await r.json();
    if (!Array.isArray(rows)) throw new Error("suppression lookup shape");
    for (const row of rows) if (row && typeof row.email_bidx === "string") out.add(row.email_bidx);
  }
  return out;
}

async function getSuppressionSource(SB, SK, bidx) {
  const r = await fetch(`${SB}/rest/v1/email_suppressions?select=source&email_bidx=eq.${bidx}`, { headers: sbHeaders(SK) });
  if (!r.ok) throw new Error(`suppression lookup ${r.status}`);
  const rows = await r.json();
  return Array.isArray(rows) && rows[0] ? rows[0].source : null;
}

async function removeSuppression(SB, SK, bidx) {
  const r = await fetch(`${SB}/rest/v1/email_suppressions?email_bidx=eq.${bidx}`, { method: "DELETE", headers: sbHeaders(SK, { Prefer: "return=minimal" }) });
  if (!r.ok) throw new Error(`suppression delete ${r.status}`);
}

module.exports = { UNSUBSCRIBE_BASE, UNSUB_TAG, SOURCES, makeToken, verifyToken, unsubscribeUrl, emailBidx, addSuppression, findSuppressed, getSuppressionSource, removeSuppression };
