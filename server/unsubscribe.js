// Outreach unsubscribe helpers (CAN-SPAM): suppression-list access + HMAC-signed, non-expiring unsubscribe tokens.
// Only the email's BLIND INDEX is ever stored or put in a URL; the plaintext address never is.
// Key: derived from the existing BLIND_INDEX_KEY_B64 with a distinct label, so no new env var is needed.
// Fails closed (throws) when that key is missing or malformed.
//
// KEY ROTATION WARNING: do NOT rotate BLIND_INDEX_KEY_B64 without (1) re-indexing every row in email_suppressions
// (each email_bidx is an HMAC under this key, so old opt-outs would silently stop matching and those people would be
// emailed again) and (2) accepting that every previously issued unsubscribe link stops verifying (tokens are signed
// with a key derived from it). See docs/outreach-unsubscribe.md.
const crypto = require("crypto");
const { blindIndex } = require("./privacy/crypto");

const DEFAULT_PUBLIC_BASE_URL = "https://www.inspectortrust.com";

// Public base URL for unsubscribe links. Order: PUBLIC_BASE_URL if set and valid; otherwise, on preview deploys only
// (VERCEL_ENV === "preview"), the deploy's own VERCEL_URL if it is a valid *.vercel.app host; otherwise the production
// site. An invalid PUBLIC_BASE_URL falls back to the production site (never to VERCEL_URL) and logs a non-PII warning.
// Valid means: parses with new URL(), https, no username/password, no query, no hash, no port, path empty or "/",
// no CR/LF, quotes, backticks, backslashes or whitespace, and an allow-listed host (www.inspectortrust.com or
// inspectortrust.com; VERCEL_URL must be a *.vercel.app host). Read per call so env changes/tests take effect.
const ALLOWED_BASE_HOSTS = new Set(["www.inspectortrust.com", "inspectortrust.com"]);
const BAD_BASE_CHARS = /[\s\u0000-\u001f\u007f"'\x60\\<>]/;
function validateBaseUrl(raw, hostOk) {
  const v = String(raw == null ? "" : raw).trim();
  if (!v || BAD_BASE_CHARS.test(v)) return null;
  let u;
  try { u = new URL(v); } catch (_) { return null; }
  if (u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (u.search || u.hash || u.port) return null;
  if (u.pathname !== "/" && u.pathname !== "") return null;
  if (!hostOk(u.hostname.toLowerCase())) return null;
  return "https://" + u.hostname.toLowerCase();
}
function publicBaseUrl(env = process.env) {
  const explicit = String(env.PUBLIC_BASE_URL == null ? "" : env.PUBLIC_BASE_URL).trim();
  if (explicit) {
    const ok = validateBaseUrl(explicit, (h) => ALLOWED_BASE_HOSTS.has(h));
    if (ok) return ok;
    try { require("./privacy/log").safeLog("warn", "PUBLIC_BASE_URL invalid; using default", { route: "unsubscribe", code: "BASE_URL_INVALID" }); }
    catch (_) { console.warn("PUBLIC_BASE_URL invalid; using default"); }
    return DEFAULT_PUBLIC_BASE_URL;
  }
  if (env.VERCEL_ENV === "preview") {
    const vercel = String(env.VERCEL_URL == null ? "" : env.VERCEL_URL).trim();
    if (vercel) {
      const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(vercel) ? vercel : "https://" + vercel;
      const ok = validateBaseUrl(withScheme, (h) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.vercel\.app$/.test(h));
      if (ok) return ok;
    }
  }
  return DEFAULT_PUBLIC_BASE_URL;
}
const unsubscribeBase = () => `${publicBaseUrl()}/api/unsubscribe`;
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

const unsubscribeUrl = (token) => `${unsubscribeBase()}?t=${token}`;

// Suppression matching key for an address: trim + lowercase (done by blindIndex too), and drop a "+tag" from the local
// part, so person+promo@ matches the suppression stored for person@. Applied to EVERY store and lookup via emailBidx.
// Delivery still goes to the address as entered. A local part that is only "+tag" is left as-is.
function normalizeEmail(email) {
  const e = String(email == null ? "" : email).trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at <= 0) return e;
  const local = e.slice(0, at), plus = local.indexOf("+");
  return (plus > 0 ? local.slice(0, plus) : local) + e.slice(at);
}
const emailBidx = (email) => blindIndex(normalizeEmail(email));

const sbHeaders = (SK, extra = {}) => ({ apikey: SK, Authorization: `Bearer ${SK}`, ...extra });

// Idempotent insert. An existing row is never weakened: if the new source is a recipient opt-out (one_click/link) or a
// bounce/complaint and the stored row is an admin entry, the row is upgraded to the new source, so it cannot later be
// removed without confirmResubscribe. Throws on any failure.
async function addSuppression(SB, SK, bidx, source) {
  if (!SOURCES.includes(source)) throw new Error("bad source");
  const r = await fetch(`${SB}/rest/v1/email_suppressions?on_conflict=email_bidx`, {
    method: "POST",
    headers: sbHeaders(SK, { "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" }),
    body: JSON.stringify({ email_bidx: bidx, reason: REASON_FOR_SOURCE[source], source }),
  });
  if (!r.ok) throw new Error(`suppression insert ${r.status}`);
  if (source !== "admin") {
    const u = await fetch(`${SB}/rest/v1/email_suppressions?email_bidx=eq.${bidx}&source=eq.admin`, {
      method: "PATCH",
      headers: sbHeaders(SK, { "Content-Type": "application/json", Prefer: "return=minimal" }),
      body: JSON.stringify({ source, reason: REASON_FOR_SOURCE[source] }),
    });
    if (!u.ok) throw new Error(`suppression upgrade ${u.status}`);
  }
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

module.exports = { publicBaseUrl, unsubscribeBase, normalizeEmail, DEFAULT_PUBLIC_BASE_URL, UNSUB_TAG, SOURCES, makeToken, verifyToken, unsubscribeUrl, emailBidx, addSuppression, findSuppressed, getSuppressionSource, removeSuppression };
